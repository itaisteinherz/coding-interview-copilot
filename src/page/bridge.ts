import type {BridgeMessage, HighlightItem} from '../shared/types.js';
import {isLineNumber, sanitizeHighlightItems} from '../shared/highlights.js';
import {makeLineMapper} from '../shared/line-map.js';
import {BUILD_ID} from '../shared/build.js';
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
import {ensureStyle, solidColour, type ActiveKind} from './style.js';
import {findCodeMirror, type CodeEditor} from './codemirror.js';

const POLL_MS = 1000;
const POLL_LIMIT_MS = 30_000;

type Highlights = {reviewedCode: string; reviewedAt: number; items: HighlightItem[]};
type Hover = {reviewedAt: number; start: number; end: number};
type Decorated = {editor: EditorLike; collection: DecorationsCollectionLike};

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

type IssueKind = HighlightItem['severity'] | 'integrity';
type MappedItem = {start: number; end: number; kind: IssueKind; message: string};

/**
`items` mapped from the reviewed code onto the live text `current` (`lineCount` lines).
Items on changed lines are dropped; ranges are clamped to the line count.
*/
function mapItems({reviewedCode, items}: Highlights, current: string, lineCount: number): MappedItem[] {
    const map = makeLineMapper(reviewedCode, current);
    const mapped: MappedItem[] = [];
    for (const item of items) {
        const range = map(item.start, item.end);
        if (!range || range.start > lineCount) {
            continue;
        }

        mapped.push({
            start: range.start, end: Math.min(range.end, lineCount), kind: item.category === 'integrity' ? 'integrity' : item.severity, message: item.message,
        });
    }

    return mapped;
}

/**
Whole-line decorations for the highlights, mapped onto `model`'s live text (see mapItems).
*/
function toDecorations(highlights: Highlights, model: ModelLike): DecorationLike[] {
    return mapItems(highlights, model.getValue(), model.getLineCount()).map(({
        start, end, kind, message,
    }) => ({
        range: {
            startLineNumber: start, startColumn: 1, endLineNumber: end, endColumn: 1,
        },
        options: {
            isWholeLine: true,
            className: `cic-line cic-${kind}`,
            linesDecorationsClassName: `cic-bar cic-${kind}`,
            hoverMessage: {value: escapeHover(message), isTrusted: false},
            overviewRuler: {color: solidColour[kind], position: 4},
        },
    }));
}

const kindRank = ['integrity', 'error', 'warning', 'info'] as const;

/**
The hovered range's colour: that of the issue with exactly this range (the most severe one), else `ref`.
*/
function activeKind(items: HighlightItem[], {start, end}: Hover): ActiveKind {
    const kinds = new Set<ActiveKind>(items
        .filter(i => i.start === start && i.end === end)
        .map(i => (i.category === 'integrity' ? 'integrity' : i.severity)));
    return kindRank.find(k => kinds.has(k)) ?? 'ref';
}

/**
The hovered panel row's lines and colour, mapped like the issues onto `current`; null if its lines changed.
*/
function mapHover(highlights: Highlights, hover: Hover, current: string, lineCount: number): {start: number; end: number; kind: ActiveKind} | null {
    const range = makeLineMapper(highlights.reviewedCode, current)(hover.start, hover.end);
    return range && range.start <= lineCount ? {start: range.start, end: Math.min(range.end, lineCount), kind: activeKind(highlights.items, hover)} : null;
}

/**
The one stronger decoration for the hovered panel row, mapped like the issue decorations; null if its lines changed.
*/
function toHoverDecoration(highlights: Highlights, hover: Hover, model: ModelLike): DecorationLike | null {
    const mapped = mapHover(highlights, hover, model.getValue(), model.getLineCount());
    if (!mapped) {
        return null;
    }

    const {start, end, kind} = mapped;
    return {
        range: {
            startLineNumber: start, startColumn: 1, endLineNumber: end, endColumn: 1,
        },
        options: {
            isWholeLine: true,
            className: `cic-active cic-${kind}`,
            linesDecorationsClassName: `cic-bar-active cic-${kind}`,
        },
    };
}

const lineCountOf = (text: string) => text.split('\n').length;

/**
 Page bridge (MAIN world). Observes Monaco (window.monaco), else CodeMirror 6 or 5
 (codemirror.ts), via getters and listeners and posts snapshots to the content script.
 Its only additions to the page are local decorations (Monaco's decorations API,
 CodeMirror 5 line classes, the CodeMirror 6 overlay) and one <style>; it may scroll
 the viewer (reveal, never on hover). It never touches text, cursor, selection, focus
 or options. Returns a function that stops it.
 */
export function startBridge(
    win: Window & {monaco?: MonacoLike},
    options: {debounceMs?: number; maxWaitMs?: number} = {},
): () => void {
    // Called by a newer build taking over the page; `stop` is defined below, long before that can happen.
    const release = claimOnce(win, '__codingInterviewCopilotBridge', BUILD_ID, () => {
        stop();
    });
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
    let decorations: Decorated | null = null;
    // The hovered panel row: its own single-decoration collection, so issue decorations are never touched.
    let lastHover: Hover | null = null;
    let hoverDecorations: Decorated | null = null;
    // A CodeMirror editor, used only when the page has no window.monaco.
    let code: CodeEditor | null = null;
    let codeChangeSub: (() => void) | null = null;

    const post = (message: BridgeMessage) => {
        win.postMessage(message, origin);
    };

    const postSnapshot = () => {
        clearTimeout(debounceTimer);
        pendingSince = undefined;
        if (code) {
            post({source: 'coding-interview-copilot-bridge', type: 'snapshot', snapshot: {...code.read(), capturedAt: Date.now()}});
            return;
        }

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
        if (code) {
            const current = code.read().code;
            const lines = lastHighlights ? mapItems(lastHighlights, current, lineCountOf(current)) : [];
            if (lines.length > 0) {
                ensureStyle(win.document);
            }

            code.setHighlights(lines);
            return;
        }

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

    // (Re)maps the hovered range onto the tracked model; clears it when it no longer applies.
    function applyHover(): void {
        if (code) {
            const current = code.read().code;
            const range = lastHover && lastHighlights?.reviewedAt === lastHover.reviewedAt
                ? mapHover(lastHighlights, lastHover, current, lineCountOf(current))
                : null;
            if (range) {
                ensureStyle(win.document);
            }

            code.setHover(range);
            return;
        }

        const editor = model && !model.isDisposed() ? shownIn(model) : undefined;
        const dec = editor && lastHover && lastHighlights?.reviewedAt === lastHover.reviewedAt
            ? toHoverDecoration(lastHighlights, lastHover, model!)
            : null;
        if (!editor || !dec) {
            hoverDecorations?.collection.clear();
            return;
        }

        if (hoverDecorations?.editor !== editor) {
            hoverDecorations?.collection.clear();
            hoverDecorations = {editor, collection: editor.createDecorationsCollection()};
        }

        ensureStyle(win.document);
        hoverDecorations.collection.set([dec]);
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

            if (next && lastHover && shownIn(next) !== hoverDecorations?.editor) {
                applyHover();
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
        applyHover();
    }

    const connect = (m: MonacoLike) => {
        monaco = m;
        modelCreatedSub = m.editor.onDidCreateModel(scheduleReattach);
        attach();
    };

    // CodeMirror has no decorations that follow edits: the highlights are re-mapped onto every change.
    const connectCode = (editor: CodeEditor) => {
        code = editor;
        codeChangeSub = editor.onChange(() => {
            schedulePost();
            applyHighlights();
            applyHover();
        });
        clearInterval(pollTimer);
        postSnapshot();
    };

    // Monaco first (as before this bridge knew CodeMirror), then CodeMirror.
    const look = () => {
        if (!monaco && win.monaco) {
            connect(win.monaco);
        } else if (monaco) {
            attach();
        } else if (!code) {
            // Known limit: once a CodeMirror editor is found, polling stops, so a window.monaco that loads later is
            // not picked up.
            const editor = findCodeMirror(win.document);
            if (editor) {
                connectCode(editor);
            }
        }
    };

    // A relay injected after this bridge started (extension installed/updated with the pad open)
    // asks for the current state. Read-only: it only re-posts what the bridge already reports.
    const onResync = () => {
        if (code !== null || (model && !model.isDisposed())) {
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
        // A new review, or highlighting turned off (no items): the hovered row no longer applies.
        if (lastHover && (lastHover.reviewedAt !== reviewedAt || items.length === 0)) {
            lastHover = null;
        }

        applyHover();
    };

    // Scrolls the interviewer's view only (no cursor, selection or focus change). Lines refer to the
    // review named by `reviewedAt`, which must be the one whose highlights the bridge holds; they are
    // mapped onto the live text. No highlights, another review, or an edited range means no reveal.
    const onReveal = ({reviewedAt, start, end}: Record<string, unknown>) => {
        if (code) {
            if (!lastHighlights || reviewedAt !== lastHighlights.reviewedAt || !isLineNumber(start) || !isLineNumber(end) || end < start) {
                return;
            }

            const current = code.read().code;
            const range = makeLineMapper(lastHighlights.reviewedCode, current)(start, end);
            const lineCount = lineCountOf(current);
            if (range && range.start <= lineCount) {
                code.reveal(range.start, Math.min(range.end, lineCount));
            }

            return;
        }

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

    // A stronger local decoration on the hovered row's lines (same review and mapping rules as reveal).
    // No scroll, cursor, selection or focus change. `start: null` clears, whatever review it names.
    const onHover = ({reviewedAt, start, end}: Record<string, unknown>) => {
        if (start === null) {
            lastHover = null;
        } else if (typeof reviewedAt === 'number' && isLineNumber(start) && isLineNumber(end) && end >= start) {
            // Only for the review whose highlights the bridge holds; anything else drops the hover.
            lastHover = lastHighlights?.reviewedAt === reviewedAt ? {reviewedAt, start, end} : null;
        } else {
            return;
        }

        applyHover();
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

            case 'hover': {
                onHover(data);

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
        hoverDecorations?.collection.clear();
        hoverDecorations = null;
        codeChangeSub?.();
        codeChangeSub = null;
        code?.dispose();
        code = null;
        lastHover = null;
        lastHighlights = null;
        release();
    };

    look();

    if (model === null && code === null) {
        let waited = 0;
        pollTimer = setInterval(() => {
            waited += POLL_MS;
            look();
            if (model !== null || code !== null || waited < POLL_LIMIT_MS) {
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
