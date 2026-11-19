import type {BridgeMessage, HighlightItem} from '../shared/types.js';
import {isLineNumber, sanitizeHighlightItems} from '../shared/highlights.js';
import {makeLineMapper} from '../shared/line-map.js';
import {claimOnce} from '../shared/once.js';
import {noop} from '../shared/noop.js';
import {
    findActiveModel,
    type DecorationLike,
    type DecorationsCollectionLike,
    type Disposable,
    type EditorLike,
    type ModelLike,
    type MonacoLike,
} from './find-model.js';
import {ensureStyle, solidColour} from './style.js';

const POLL_MS = 1000;
const POLL_LIMIT_MS = 30_000;

type Highlights = {reviewedCode: string; reviewedAt: number; items: HighlightItem[]};

/**
Hover text is Markdown: backslash-escape ASCII punctuation and entity-encode `&`, `<`, `>`
so issue text renders literally and never as HTML or links.
*/
function escapeHover(text: string): string {
    return text
        .replaceAll(/[!"#$%'()*+,\-./:;=?@[\\\]^_`{|}~]/gu, String.raw`\$&`)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
}

/**
Whole-line decorations for `items`, mapped from the reviewed code onto `model`'s live text.
Items on changed lines are dropped; ranges are clamped to the model's line count.
*/
function toDecorations({reviewedCode, items}: Highlights, model: ModelLike): DecorationLike[] {
    const map = makeLineMapper(reviewedCode, model.getValue());
    const lineCount = model.getLineCount();
    const decorations: DecorationLike[] = [];
    for (const item of items) {
        const range = map(item.start, item.end);
        if (!range || range.start > lineCount) {
            continue;
        }

        const kind = item.category === 'integrity' ? 'integrity' : item.severity;
        decorations.push({
            range: {
                startLineNumber: range.start, startColumn: 1, endLineNumber: Math.min(range.end, lineCount), endColumn: 1,
            },
            options: {
                isWholeLine: true,
                className: `cic-line cic-${kind}`,
                linesDecorationsClassName: `cic-bar cic-${kind}`,
                hoverMessage: {value: escapeHover(item.message), isTrusted: false},
                overviewRuler: {color: solidColour[kind], position: 4},
            },
        });
    }

    return decorations;
}

/**
 Page bridge (MAIN world). Observes Monaco via getters and listeners and posts
 snapshots to the content script. Its only additions to the page are local
 decorations (decorations API) and one <style>; it may scroll the viewer
 (reveal). It never touches text, cursor, selection, focus or options.
 Returns a function that stops it.
 */
export function startBridge(
    win: Window & {monaco?: MonacoLike},
    options: {debounceMs?: number; maxWaitMs?: number} = {},
): () => void {
    const release = claimOnce(win, '__codingInterviewCopilotBridge');
    if (!release) {
        return noop;
    }

    const debounceMs = options.debounceMs ?? 750;
    const maxWaitMs = options.maxWaitMs ?? 2000;
    const {origin} = win.location;
    let isStopped = false;
    let monaco: MonacoLike | null = null;
    let model: ModelLike | null = null;
    let modelSubs: Disposable[] = [];
    let modelCreatedSub: Disposable | null = null;
    const editorSubs = new Map<EditorLike, Disposable>();
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingSince: number | undefined; // When the oldest change not yet posted happened
    let reattachTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let hasGivenUp = false;
    let lastHighlights: Highlights | null = null;
    let decorations: {editor: EditorLike; collection: DecorationsCollectionLike} | null = null;

    const post = (message: BridgeMessage) => {
        win.postMessage(message, origin);
    };

    const postSnapshot = () => {
        clearTimeout(debounceTimer);
        pendingSince = undefined;
        if (!model || model.isDisposed()) {
            return;
        }

        post({
            source: 'coding-interview-copilot-bridge',
            type: 'snapshot',
            snapshot: {
                code: model.getValue(),
                language: model.getLanguageId(),
                versionId: model.getVersionId(),
                capturedAt: Date.now(),
            },
        });
    };

    // Debounced, but never held back longer than maxWaitMs, so code typed without a pause still reaches the worker.
    const schedulePost = () => {
        clearTimeout(debounceTimer);
        const t = Date.now();
        pendingSince ??= t;
        debounceTimer = setTimeout(postSnapshot, Math.max(0, Math.min(debounceMs, pendingSince + maxWaitMs - t)));
    };

    const scheduleReattach = () => {
        clearTimeout(reattachTimer);
        // OnDidCreateModel fires before editor.setModel, and onWillDispose before the
        // disposed flag is set; look again next tick (fallback to onDidChangeModel).
        reattachTimer = setTimeout(attach, 0);
    };

    const clearModelSubs = () => {
        for (const s of modelSubs) {
            s.dispose();
        }

        modelSubs = [];
    };

    const shownIn = (m: ModelLike) => monaco?.editor.getEditors().find(ed => ed.getModel() === m);

    // (Re)maps the last highlights from scratch onto the tracked model, in the editor showing it.
    function applyHighlights(): void {
        if (!lastHighlights || !model || model.isDisposed()) {
            return;
        }

        const editor = shownIn(model);
        const decs = editor ? toDecorations(lastHighlights, model) : [];
        if (!editor || decs.length === 0) {
            decorations?.collection.clear();
            return;
        }

        if (decorations?.editor !== editor) {
            decorations?.collection.clear();
            decorations = {editor, collection: editor.createDecorationsCollection()};
        }

        ensureStyle(win.document);
        decorations.collection.set(decs);
    }

    function watchEditors(m: MonacoLike): void {
        for (const ed of m.editor.getEditors()) {
            if (!editorSubs.has(ed)) {
                editorSubs.set(ed, ed.onDidChangeModel(attach));
            }
        }
    }

    function attach(): void {
        if (isStopped || !monaco) {
            return;
        }

        watchEditors(monaco);
        const next = findActiveModel(monaco);
        if (next === model && (!next?.isDisposed())) {
            // Same model, but now in a different editor: decorations are per editor.
            if (next && lastHighlights && shownIn(next) !== decorations?.editor) {
                applyHighlights();
            }

            return;
        }

        clearModelSubs();
        clearTimeout(debounceTimer);
        pendingSince = undefined;
        model = next;
        if (!next) {
            return;
        }

        modelSubs = [
            next.onDidChangeContent(schedulePost),
            next.onDidChangeLanguage(schedulePost),
            next.onWillDispose(scheduleReattach),
        ];
        clearInterval(pollTimer);
        postSnapshot();
        applyHighlights();
    }

    const connect = (m: MonacoLike) => {
        monaco = m;
        modelCreatedSub = m.editor.onDidCreateModel(scheduleReattach);
        attach();
    };

    // A relay injected after this bridge started (extension installed/updated with the pad open)
    // asks for the current state. Read-only: it only re-posts what the bridge already reports.
    const onResync = () => {
        if (model && !model.isDisposed()) {
            postSnapshot();
        } else if (hasGivenUp) {
            post({source: 'coding-interview-copilot-bridge', type: 'no-editor'});
        }
    };

    // Untrusted page input: validated, capped and truncated before use.
    const onHighlights = (data: Record<string, unknown>) => {
        const items = sanitizeHighlightItems(data.items);
        const {reviewedCode, reviewedAt} = data;
        if (!items || typeof reviewedCode !== 'string' || typeof reviewedAt !== 'number' || !Number.isFinite(reviewedAt)) {
            return;
        }

        lastHighlights = {reviewedCode, reviewedAt, items};
        applyHighlights();
    };

    // Scrolls the interviewer's view only (no cursor, selection or focus change). Lines refer to the
    // review named by `reviewedAt`, which must be the one whose highlights the bridge holds; they are
    // mapped onto the live text. No highlights, another review, or an edited range means no reveal.
    const onReveal = ({reviewedAt, start, end}: Record<string, unknown>) => {
        if (!lastHighlights || !model || reviewedAt !== lastHighlights.reviewedAt || model.isDisposed() || !isLineNumber(start) || !isLineNumber(end) || end < start) {
            return;
        }

        const range = makeLineMapper(lastHighlights.reviewedCode, model.getValue())(start, end);
        if (!range) {
            return;
        }

        const lineCount = model.getLineCount();
        shownIn(model)?.revealLinesInCenterIfOutsideViewport(Math.min(range.start, lineCount), Math.min(range.end, lineCount));
    };

    const onMessage = (event: MessageEvent) => {
        const data = event.data as Record<string, unknown> | null | undefined;
        if (event.source !== win || event.origin !== origin || data?.source !== 'coding-interview-copilot-relay') {
            return;
        }

        switch (data.type) {
            case 'resync': {
                onResync();

                break;
            }

            case 'highlights': {
                onHighlights(data);

                break;
            }

            case 'reveal': {
                onReveal(data);

                break;
            }
        // No default
        }
    };

    win.addEventListener('message', onMessage);

    const stop = () => {
        isStopped = true;
        win.removeEventListener('message', onMessage);
        clearModelSubs();
        modelCreatedSub?.dispose();
        editorSubs.forEach(s => {
            s.dispose();
        });
        editorSubs.clear();
        modelCreatedSub = null;
        clearTimeout(debounceTimer);
        clearTimeout(reattachTimer);
        clearInterval(pollTimer);
        decorations?.collection.clear();
        decorations = null;
        lastHighlights = null;
        release();
    };

    if (win.monaco) {
        connect(win.monaco);
    }

    if (model === null) {
        let waited = 0;
        pollTimer = setInterval(() => {
            waited += POLL_MS;
            if (!monaco && win.monaco) {
                connect(win.monaco);
            } else if (monaco) {
                attach();
            }

            if (model !== null || waited < POLL_LIMIT_MS) {
                return;
            }

            clearInterval(pollTimer);
            hasGivenUp = true;
            post({source: 'coding-interview-copilot-bridge', type: 'no-editor'});
        }, POLL_MS);
    }

    return stop;
}

// eslint-disable-next-line unicorn/no-optional-chaining-on-undeclared-variable -- the typeof check guards the bare `chrome` reference
if (typeof chrome === 'undefined' || (chrome.runtime?.id ?? '') === '') {
    startBridge(window);
}
