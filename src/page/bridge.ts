import type {BridgeMessage, HighlightItem} from '../shared/types.js';
import {
    isLineRange,
    kindOf,
    sanitizeHighlightItems,
} from '../shared/highlights.js';
import {makeLineMapper, type LineRange} from '../shared/line-map.js';
import {lineCount} from '../shared/text.js';
import {BUILD_ID, claimOnce} from '../shared/once.js';
import {noop} from '../shared/noop.js';
import {ensureStyle, type ActiveKind} from './style.js';
import {
    findCodeMirror,
    type CodeEditor,
    type EditorEvent,
    type HoverMark,
    type LineMark,
} from './codemirror.js';
import {monacoEditor, type MonacoLike} from './monaco.js';

const POLL_MS = 1000;
const POLL_LIMIT_MS = 30_000;

type Highlights = {reviewedCode: string; reviewedAt: number; items: HighlightItem[]};
type Hover = {reviewedAt: number; start: number; end: number};
type LineMapper = ReturnType<typeof makeLineMapper>;

const kindRank = ['integrity', 'error', 'warning', 'info'] as const;

/**
The hovered range's colour: that of the issue with exactly this range (the most severe one), else `ref`.
*/
function activeKind(items: HighlightItem[], {start, end}: Hover): ActiveKind {
    const kinds = new Set<ActiveKind>(items
        .filter(i => i.start === start && i.end === end)
        .map(i => kindOf(i)));
    return kindRank.find(k => kinds.has(k)) ?? 'ref';
}

/**
A range of the reviewed code on the live text (`lines` lines), clamped to it; null if its lines changed.
*/
function clampedRange(map: LineMapper, lines: number, start: number, end: number): LineRange | null {
    const range = map(start, end);
    return range && range.start <= lines ? {start: range.start, end: Math.min(range.end, lines)} : null;
}

/**
 Page bridge (MAIN world). Observes Monaco (window.monaco), else CodeMirror 6 or 5
 (codemirror.ts), via the unified CodeEditor interface and posts snapshots to the content script.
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
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingSince: number | undefined; // When the oldest change not yet posted happened
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let hasGivenUp = false;
    let lastHighlights: Highlights | null = null;
    let lastHover: Hover | null = null;
    let lastMapper: {reviewed: string; current: string; map: LineMapper} | undefined;
    let editor: CodeEditor | null = null;
    let editorChangeSub: (() => void) | null = null;

    // Remember the last mapper: a change re-maps both highlights and hover onto the same live text.
    const lineMapper = (reviewed: string, current: string): LineMapper => {
        if (lastMapper?.reviewed !== reviewed || lastMapper.current !== current) {
            lastMapper = {reviewed, current, map: makeLineMapper(reviewed, current)};
        }

        return lastMapper.map;
    };

    const currentText = (): {code: string; lines: number} | null => {
        const snap = editor?.read();
        return snap ? {code: snap.code, lines: editor!.lineCount?.() ?? lineCount(snap.code)} : null;
    };

    const mapItems = ({reviewedCode, items}: Highlights, current: string, lines: number): LineMark[] => {
        if (items.length === 0) {
            return [];
        }

        const map = lineMapper(reviewedCode, current);
        const mapped: LineMark[] = [];
        for (const item of items) {
            const range = clampedRange(map, lines, item.start, item.end);
            if (range) {
                mapped.push({...range, kind: kindOf(item), message: item.message});
            }
        }

        return mapped;
    };

    const mapHover = (highlights: Highlights, hover: Hover, current: string, lines: number): HoverMark | null => {
        const range = clampedRange(lineMapper(highlights.reviewedCode, current), lines, hover.start, hover.end);
        return range && {...range, kind: activeKind(highlights.items, hover)};
    };

    const post = (message: BridgeMessage) => {
        win.postMessage(message, origin);
    };

    const postSnapshot = () => {
        clearTimeout(debounceTimer);
        pendingSince = undefined;
        const snap = editor?.read();
        if (!snap) {
            return;
        }

        post({source: 'coding-interview-copilot-bridge', type: 'snapshot', snapshot: {...snap, capturedAt: Date.now()}});
    };

    // Debounced, but never held back longer than maxWaitMs, so code typed without a pause still reaches the worker.
    const schedulePost = () => {
        clearTimeout(debounceTimer);
        const t = Date.now();
        pendingSince ??= t;
        debounceTimer = setTimeout(postSnapshot, Math.max(0, Math.min(debounceMs, pendingSince + maxWaitMs - t)));
    };

    // (Re)maps the last highlights from scratch onto the live editor text.
    const applyHighlights = (live?: {code: string; lines: number}): void => {
        if (!editor || !lastHighlights) {
            return;
        }

        if (lastHighlights.items.length === 0) {
            editor.setHighlights([]);
            return;
        }

        const text = live ?? currentText();
        if (!text) {
            return;
        }

        const lines = mapItems(lastHighlights, text.code, text.lines);
        if (lines.length > 0) {
            ensureStyle(win.document);
        }

        editor.setHighlights(lines);
    };

    // (Re)maps the hovered range onto the live editor text; clears it when it no longer applies.
    const applyHover = (live?: {code: string; lines: number}): void => {
        if (!editor) {
            return;
        }

        const shouldMap = lastHover !== null && lastHighlights?.reviewedAt === lastHover.reviewedAt;
        const text = shouldMap ? (live ?? currentText()) : null;
        const range = text && lastHover && lastHighlights
            ? mapHover(lastHighlights, lastHover, text.code, text.lines)
            : null;
        if (range) {
            ensureStyle(win.document);
        }

        editor.setHover(range);
    };

    // Re-maps both highlights and hover against one read of the editor text.
    const applyMarks = (): void => {
        const requiresText = (lastHighlights !== null && lastHighlights.items.length > 0)
            || (lastHover !== null && lastHighlights?.reviewedAt === lastHover.reviewedAt);
        const live = requiresText ? (currentText() ?? undefined) : undefined;
        applyHighlights(live);
        applyHover(live);
    };

    const onEditorReady = () => {
        clearInterval(pollTimer);
        postSnapshot();
        applyMarks();
    };

    const onEditorChange = (event: EditorEvent = 'content') => {
        if (event === 'language') {
            schedulePost();
            return;
        }

        if (event === 'view') {
            applyMarks();
            return;
        }

        if (event === 'model') {
            clearTimeout(debounceTimer);
            pendingSince = undefined;
            onEditorReady();
            return;
        }

        schedulePost();
        applyMarks();
    };

    const connect = (found: CodeEditor) => {
        editor = found;
        editorChangeSub = found.onChange(onEditorChange);
        if (found.read() !== null) {
            onEditorReady();
        }
    };

    // Monaco first, then CodeMirror.
    const look = () => {
        if (editor) {
            editor.refresh?.();
            return;
        }

        if (win.monaco) {
            connect(monacoEditor(win.monaco));
            return;
        }

        // Known limit: once a CodeMirror editor is found, polling stops, so a window.monaco that loads later is
        // not picked up.
        const cm = findCodeMirror(win.document);
        if (cm) {
            connect(cm);
        }
    };

    const hasLiveEditor = (): boolean => editor !== null && editor.read() !== null;

    // A relay injected after this bridge started (extension installed/updated with the pad open)
    // asks for the current state. Read-only: it only re-posts what the bridge already reports.
    const onResync = () => {
        if (hasLiveEditor()) {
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
        // A new review, or highlighting turned off (no items): the hovered row no longer applies.
        if (lastHover && (lastHover.reviewedAt !== reviewedAt || items.length === 0)) {
            lastHover = null;
        }

        applyMarks();
    };

    // Scrolls the interviewer's view only (no cursor, selection or focus change). Lines refer to the
    // review named by `reviewedAt`, which must be the one whose highlights the bridge holds; they are
    // mapped onto the live text. Scrolling only, so a mapped range past the end is clamped rather than dropped.
    const onReveal = (m: Record<string, unknown>) => {
        if (!editor || !lastHighlights || m.reviewedAt !== lastHighlights.reviewedAt || !isLineRange(m)) {
            return;
        }

        const text = currentText();
        if (!text || text.lines < 1) {
            return;
        }

        const range = lineMapper(lastHighlights.reviewedCode, text.code)(m.start, m.end);
        if (!range) {
            return;
        }

        editor.reveal(Math.min(range.start, text.lines), Math.min(range.end, text.lines));
    };

    // A stronger local decoration on the hovered row's lines (same review and mapping rules as reveal).
    // No scroll, cursor, selection or focus change. `start: null` clears, whatever review it names.
    const onHover = (m: Record<string, unknown>) => {
        const {reviewedAt} = m;
        if (m.start === null) {
            lastHover = null;
        } else if (typeof reviewedAt === 'number' && Number.isFinite(reviewedAt) && isLineRange(m)) {
            // Only for the review whose highlights the bridge holds; anything else drops the hover.
            lastHover = lastHighlights?.reviewedAt === reviewedAt ? {reviewedAt, start: m.start, end: m.end} : null;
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
        win.removeEventListener('message', onMessage);
        clearTimeout(debounceTimer);
        clearInterval(pollTimer);
        editorChangeSub?.();
        editorChangeSub = null;
        editor?.dispose();
        editor = null;
        lastHover = null;
        lastHighlights = null;
        lastMapper = undefined;
        release();
    };

    look();

    if (!hasLiveEditor()) {
        let waited = 0;
        pollTimer = setInterval(() => {
            waited += POLL_MS;
            look();
            if (hasLiveEditor() || waited < POLL_LIMIT_MS) {
                return;
            }

            clearInterval(pollTimer);
            hasGivenUp = true;
            post({source: 'coding-interview-copilot-bridge', type: 'no-editor'});
        }, POLL_MS);
    }

    return stop;
}

// Guarded by BUILD_ID !== 'dev' so importing this module in tests never leaks a live 1 s interval.
// eslint-disable-next-line unicorn/no-optional-chaining-on-undeclared-variable -- the typeof check guards the bare `chrome` reference
if (BUILD_ID !== 'dev' && typeof window !== 'undefined' && (typeof chrome === 'undefined' || (chrome.runtime?.id ?? '') === '')) {
    startBridge(window);
}
