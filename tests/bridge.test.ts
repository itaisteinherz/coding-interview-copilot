import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {startBridge} from '../src/page/bridge.js';
import {ensureStyle} from '../src/page/style.js';
import {makeModel, makeMonaco} from './fake-monaco.js';
import {installResizeObserver, makeCm5, makeCm6} from './fake-codemirror.js';

function makeWin(monaco?: unknown) {
    const postMessage = vi.fn();
    const listeners = new Set<(event: any) => void>();
    const win = {
        monaco,
        postMessage,
        location: {origin: 'https://rustpad.io'},
        document: document.implementation.createHTMLDocument('pad'),
        addEventListener: vi.fn((type: string, f: (event: any) => void) => type === 'message' && listeners.add(f)),
        removeEventListener: vi.fn((type: string, f: (event: any) => void) => type === 'message' && listeners.delete(f)),
    } as any;
    // Delivers a window message as the browser would (source/origin set by the sender's window).
    const deliver = (data: unknown, from: {source?: unknown; origin?: string} = {}) => {
        for (const f of listeners) {
            f({data, source: from.source ?? win, origin: from.origin ?? 'https://rustpad.io'});
        }
    };

    return {
        win, postMessage, deliver, listeners,
    };
}

const resync = {source: 'coding-interview-copilot-relay', type: 'resync'};

const msgs = (pm: ReturnType<typeof vi.fn>) => pm.mock.calls.map(c => c[0]);

describe('startBridge', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
    });
    afterEach(() => vi.useRealTimers());

    it('takes over from a bridge an extension update left running: stops it, then works', () => {
        const a = makeModel('let x', 'typescript');
        const {win, postMessage} = makeWin(makeMonaco([a], a).monaco);
        const oldStop = vi.fn();
        Object.defineProperty(win, '__codingInterviewCopilotBridge', {value: {build: '0.1.1+1', stop: oldStop}, configurable: true});
        startBridge(win);
        expect(oldStop).toHaveBeenCalledTimes(1);
        expect(postMessage).toHaveBeenCalledTimes(1);
    });

    it('stays inert next to a running bridge of the same build', () => {
        const a = makeModel('let x', 'typescript');
        const {win, postMessage} = makeWin(makeMonaco([a], a).monaco);
        startBridge(win);
        startBridge(win);
        expect(postMessage).toHaveBeenCalledTimes(1);
    });

    it('posts a snapshot on start with the exact origin', () => {
        const a = makeModel('let x', 'typescript');
        const {win, postMessage} = makeWin(makeMonaco([a], a).monaco);
        startBridge(win);
        expect(postMessage).toHaveBeenCalledTimes(1);
        expect(postMessage.mock.calls[0][0]).toEqual({
            source: 'coding-interview-copilot-bridge',
            type: 'snapshot',
            snapshot: {
                code: 'let x', language: 'typescript', versionId: 1, capturedAt: 1000,
            },
        });
        expect(postMessage.mock.calls[0][1]).toBe('https://rustpad.io');
    });

    it('a second bridge on the same window is inert (one set of posts)', () => {
        const a = makeModel('a');
        const {win, postMessage} = makeWin(makeMonaco([a], a).monaco);
        const stop1 = startBridge(win);
        const stop2 = startBridge(win);
        expect(postMessage).toHaveBeenCalledTimes(1);
        postMessage.mockClear();
        a._edit('ab');
        vi.advanceTimersByTime(750);
        expect(postMessage).toHaveBeenCalledTimes(1);
        stop2();
        a._edit('abc');
        vi.advanceTimersByTime(750);
        expect(postMessage).toHaveBeenCalledTimes(2); // Stopping the inert one did not stop the live one
        stop1();
        expect(startBridge(win)).toBeTypeOf('function'); // Marker cleared after stop
        expect(postMessage).toHaveBeenCalledTimes(3);
    });

    it('debounces content changes to one post after the last change', () => {
        const a = makeModel('a');
        const {win, postMessage} = makeWin(makeMonaco([a], a).monaco);
        startBridge(win);
        postMessage.mockClear();
        a._edit('ab');
        vi.advanceTimersByTime(500);
        a._edit('abc');
        vi.advanceTimersByTime(749);
        expect(postMessage).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(postMessage).toHaveBeenCalledTimes(1);
        expect(msgs(postMessage)[0].snapshot.code).toBe('abc');
        vi.advanceTimersByTime(5000);
        expect(postMessage).toHaveBeenCalledTimes(1);
    });

    it('posts at least every 2 s while the candidate types without pausing', () => {
        const a = makeModel('a');
        const {win, postMessage} = makeWin(makeMonaco([a], a).monaco);
        startBridge(win);
        postMessage.mockClear();
        const at: number[] = [];
        postMessage.mockImplementation(() => {
            at.push(Date.now() - 1000);
        });
        for (let i = 0; i < 50; i++) { // A keystroke every 200 ms for 10 s
            a._edit(`a${i}`);
            vi.advanceTimersByTime(200);
        }

        expect(at).toEqual([2000, 4000, 6000, 8000, 10_000]);
        expect(msgs(postMessage).at(-1).snapshot.code).toBe('a49');
        vi.advanceTimersByTime(750);
        expect(at).toEqual([2000, 4000, 6000, 8000, 10_000]); // The last edit (a49) was already posted at 10 s
        a._edit('b');
        vi.advanceTimersByTime(750);
        expect(at.at(-1)).toBe(11_500);
    });

    it('honors debounceMs', () => {
        const a = makeModel('a');
        const {win, postMessage} = makeWin(makeMonaco([a], a).monaco);
        startBridge(win, {debounceMs: 100});
        postMessage.mockClear();
        a._edit('b');
        vi.advanceTimersByTime(100);
        expect(postMessage).toHaveBeenCalledTimes(1);
    });

    it('re-attaches to a new model after the old one is disposed', () => {
        const a = makeModel('old');
        const m = makeMonaco([a], a);
        const {win, postMessage} = makeWin(m.monaco);
        startBridge(win);
        postMessage.mockClear();
        const b = makeModel('new', 'python');
        a._dispose();
        m.fireCreate(b);
        m.setEditorModel(b);
        vi.advanceTimersByTime(0);
        const last = msgs(postMessage).at(-1);
        expect(last.snapshot).toMatchObject({code: 'new', language: 'python', versionId: 1});
        postMessage.mockClear();
        b._edit('newer');
        vi.advanceTimersByTime(750);
        expect(msgs(postMessage).at(-1).snapshot.code).toBe('newer');
    });

    it('follows editor.setModel(B) after create fired first, without disposing A', () => {
        const a = makeModel('A code');
        const m = makeMonaco([a], a);
        const {win, postMessage} = makeWin(m.monaco);
        startBridge(win);
        postMessage.mockClear();
        const b = makeModel('B code', 'python');
        m.fireCreate(b); // Real Monaco: create fires while the editor still shows A
        vi.advanceTimersByTime(0);
        expect(postMessage).not.toHaveBeenCalled();
        m.setEditorModel(b); // Then setModel -> onDidChangeModel
        expect(msgs(postMessage).at(-1).snapshot).toMatchObject({code: 'B code', language: 'python'});
        postMessage.mockClear();
        a._edit('stale');
        b._edit('B2');
        vi.advanceTimersByTime(750);
        expect(msgs(postMessage)).toHaveLength(1);
        expect(msgs(postMessage)[0].snapshot.code).toBe('B2');
    });

    it('falls back to the deferred path when setModel fires no event', () => {
        const a = makeModel('A');
        const m = makeMonaco([a], a);
        const {win, postMessage} = makeWin(m.monaco);
        startBridge(win);
        postMessage.mockClear();
        const b = makeModel('B');
        m.fireCreate(b);
        m.setEditorModel(b, true);
        vi.advanceTimersByTime(0);
        expect(msgs(postMessage).at(-1).snapshot.code).toBe('B');
    });

    it('reports a language change on the same model', () => {
        const a = makeModel('a', 'javascript');
        const {win, postMessage} = makeWin(makeMonaco([a], a).monaco);
        startBridge(win);
        postMessage.mockClear();
        a._setLanguage('python');
        vi.advanceTimersByTime(750);
        expect(postMessage).toHaveBeenCalledTimes(1);
        expect(msgs(postMessage)[0].snapshot).toMatchObject({code: 'a', language: 'python', versionId: 1});
    });

    it('re-attaches when the active model is disposed and a replacement already exists', () => {
        const a = makeModel('old');
        const b = makeModel('other');
        const m = makeMonaco([a, b]);
        const {win, postMessage} = makeWin(m.monaco);
        startBridge(win);
        postMessage.mockClear();
        a._dispose();
        vi.advanceTimersByTime(0);
        expect(msgs(postMessage).at(-1).snapshot.code).toBe('other');
    });

    it('does not post twice for an unchanged model', () => {
        const a = makeModel('a');
        const m = makeMonaco([a], a);
        const {win, postMessage} = makeWin(m.monaco);
        startBridge(win);
        postMessage.mockClear();
        m.fireCreate(makeModel('unused'));
        expect(postMessage).not.toHaveBeenCalled();
    });

    it('stop removes all listeners and timers', () => {
        const a = makeModel('a');
        const m = makeMonaco([a], a);
        const {win, postMessage} = makeWin(m.monaco);
        const stop = startBridge(win);
        a._edit('b');
        postMessage.mockClear();
        stop();
        vi.advanceTimersByTime(60_000);
        expect(postMessage).not.toHaveBeenCalled();
        expect(a._listenerCount()).toBe(0);
        expect(m.createListenerCount()).toBe(0);
        expect(m.editorListenerCount()).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('polls for monaco, then starts when it appears', () => {
        const {win, postMessage} = makeWin(undefined);
        startBridge(win);
        expect(postMessage).not.toHaveBeenCalled();
        vi.advanceTimersByTime(3000);
        const a = makeModel('late');
        win.monaco = makeMonaco([a], a).monaco;
        vi.advanceTimersByTime(1000);
        expect(msgs(postMessage)).toHaveLength(1);
        expect(msgs(postMessage)[0].snapshot.code).toBe('late');
        vi.advanceTimersByTime(60_000);
        expect(postMessage).toHaveBeenCalledTimes(1);
    });

    it('posts no-editor once after 30s without monaco', () => {
        const {win, postMessage} = makeWin(undefined);
        startBridge(win);
        vi.advanceTimersByTime(29_999);
        expect(postMessage).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(msgs(postMessage)).toEqual([{source: 'coding-interview-copilot-bridge', type: 'no-editor'}]);
        expect(postMessage.mock.calls[0][1]).toBe('https://rustpad.io');
        vi.advanceTimersByTime(60_000);
        expect(postMessage).toHaveBeenCalledTimes(1);
    });

    it('answers a relay resync with a fresh snapshot', () => {
        const a = makeModel('let x', 'typescript');
        const {win, postMessage, deliver} = makeWin(makeMonaco([a], a).monaco);
        startBridge(win);
        postMessage.mockClear();
        deliver(resync);
        expect(msgs(postMessage)).toEqual([{
            source: 'coding-interview-copilot-bridge',
            type: 'snapshot',
            snapshot: {
                code: 'let x', language: 'typescript', versionId: a.getVersionId(), capturedAt: 1000,
            },
        }]);
    });

    it('answers a resync with no-editor once it has given up, and stays quiet while still looking', () => {
        const {win, postMessage, deliver} = makeWin(undefined);
        startBridge(win);
        deliver(resync);
        expect(postMessage).not.toHaveBeenCalled();
        vi.advanceTimersByTime(30_000);
        postMessage.mockClear();
        deliver(resync);
        expect(msgs(postMessage)).toEqual([{source: 'coding-interview-copilot-bridge', type: 'no-editor'}]);
    });

    it('ignores resyncs from other windows, other origins, or with the wrong shape', () => {
        const a = makeModel('x', 'python');
        const {win, postMessage, deliver} = makeWin(makeMonaco([a], a).monaco);
        startBridge(win);
        postMessage.mockClear();
        deliver(resync, {source: {}});
        deliver(resync, {origin: 'https://evil.example'});
        deliver({...resync, type: 'other'});
        deliver({source: 'coding-interview-copilot-bridge', type: 'resync'});
        expect(postMessage).not.toHaveBeenCalled();
    });

    it('stops listening for resyncs when stopped', () => {
        const a = makeModel('x', 'python');
        const {win, listeners} = makeWin(makeMonaco([a], a).monaco);
        const stop = startBridge(win);
        expect(listeners.size).toBe(1);
        stop();
        expect(listeners.size).toBe(0);
    });

    it('never calls a mutator (fake throws MUTATION)', () => {
        const a = makeModel('a');
        const m = makeMonaco([a], a);
        const {win} = makeWin(m.monaco);
        expect(() => {
            const stop = startBridge(win);
            a._edit('b');
            vi.advanceTimersByTime(2000);
            const b = makeModel('c');
            a._dispose();
            m.fireCreate(b);
            vi.advanceTimersByTime(2000);
            stop();
        }).not.toThrow();
    });
});

const relay = 'coding-interview-copilot-relay';
const item = (start: number, end: number, extra: Record<string, unknown> = {}) => ({
    start, end, severity: 'warning', category: 'bug', message: 'm', ...extra,
});
const highlights = (reviewedCode: string, items: unknown[], reviewedAt: unknown = 1) => ({
    source: relay, type: 'highlights', reviewedCode, reviewedAt, items,
});
const CODE = 'a\nb\nc\nd\ne';

function setup(code = CODE) {
    const a = makeModel(code);
    const m = makeMonaco([a], a);
    const w = makeWin(m.monaco);
    startBridge(w.win);
    return {a, m, ...w};
}

/**
The decorations passed to the latest `set` on the only collection.
*/
function lastSet(m: ReturnType<typeof makeMonaco>) {
    expect(m.collections).toHaveLength(1);
    return m.collections[0].set.mock.calls.at(-1)?.[0];
}

const lines = (decs: any[]) => decs.map(d => [d.range.startLineNumber, d.range.endLineNumber]);

describe('bridge highlights', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => vi.useRealTimers());

    it('decorates unchanged code on the right lines with the right classes', () => {
        const {m, deliver, win} = setup();
        deliver(highlights(CODE, [item(2, 3), item(5, 5, {severity: 'error'}), item(1, 1, {severity: 'info', category: 'integrity'})]));
        const decs = lastSet(m);
        expect(decs).toEqual([
            {
                range: {
                    startLineNumber: 2, startColumn: 1, endLineNumber: 3, endColumn: 1,
                },
                options: {
                    isWholeLine: true,
                    className: 'cic-line cic-warning',
                    linesDecorationsClassName: 'cic-bar cic-warning',
                    hoverMessage: {value: 'm', isTrusted: false},
                    // OverviewRulerLane.Right: issues below the fold show on the scrollbar.
                    overviewRuler: {color: 'rgb(217, 119, 6)', position: 4},
                },
            },
            expect.objectContaining({options: expect.objectContaining({className: 'cic-line cic-error', linesDecorationsClassName: 'cic-bar cic-error'})}),
            expect.objectContaining({options: expect.objectContaining({className: 'cic-line cic-integrity', linesDecorationsClassName: 'cic-bar cic-integrity'})}),
        ]);
        expect(lines(decs)).toEqual([[2, 3], [5, 5], [1, 1]]);
        expect(win.document.querySelectorAll('style#cic-highlight-style')).toHaveLength(1);
    });

    it('lands 2 lines lower after 2 lines were added at the top', () => {
        const {a, m, deliver} = setup();
        a._edit('x\ny\n' + CODE);
        deliver(highlights(CODE, [item(2, 3)]));
        expect(lines(lastSet(m))).toEqual([[4, 5]]);
    });

    it('drops an item whose line was edited', () => {
        const {a, m, deliver} = setup();
        a._edit('a\nB\nc\nd\ne');
        deliver(highlights(CODE, [item(2, 2), item(1, 3), item(4, 5)]));
        expect(lines(lastSet(m))).toEqual([[4, 5]]);
    });

    it('remaps and drops Monaco highlights when the code is edited after they were applied', () => {
        const {a, m, deliver} = setup();
        deliver(highlights(CODE, [item(2, 2), item(4, 5)]));
        expect(lines(lastSet(m))).toEqual([[2, 2], [4, 5]]);
        a._edit('x\na\nB\nc\nd\ne');
        expect(lines(lastSet(m))).toEqual([[5, 6]]);
    });

    it('clamps ranges to the model line count and drops ranges past the end (defensive)', () => {
        const {a, m, deliver} = setup();
        // The mapper never yields lines past the end; force a disagreement to exercise the clamp.
        a.getLineCount = () => 3;
        deliver(highlights(CODE, [item(2, 4), item(4, 5)]));
        expect(lines(lastSet(m))).toEqual([[2, 3]]);
    });

    it('caps 150 items at 100', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, Array.from({length: 150}, () => item(1, 1))));
        expect(lastSet(m)).toHaveLength(100);
    });

    it('truncates a 2000-char message to 500', () => {
        const {m, deliver} = setup();
        const long = item(1, 1, {message: 'x'.repeat(2000)});
        deliver(highlights(CODE, [long]));
        expect(lastSet(m)[0].options.hoverMessage.value).toBe('x'.repeat(500));
    });

    it('escapes HTML and Markdown in the hover, untrusted', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [item(1, 1, {message: '<b>x</b> *y* [l](javascript:1) a&b'})]));
        const hover = lastSet(m)[0].options.hoverMessage;
        expect(hover.isTrusted).toBe(false);
        expect(hover.value).not.toMatch(/[<>]/u);
        expect(hover.value).toContain('&lt;b&gt;x&lt;');
        expect(hover.value).toContain(String.raw`\*y\*`);
        expect(hover.value).toContain(String.raw`\[l\]\(javascript\:1\)`);
        expect(hover.value).toContain('a&amp;b');
    });

    it('rejects non-integers and negatives', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [item(1.5, 2), item(-1, 2), item(0, 1), item(3, 2), item(NaN, 1), item(2, 2)]));
        expect(lines(lastSet(m))).toEqual([[2, 2]]);
    });

    it('ignores a message whose items or reviewedCode have the wrong shape', () => {
        const {m, deliver} = setup();
        deliver({
            source: relay, type: 'highlights', reviewedCode: CODE, items: 'nope',
        });
        deliver({
            source: relay, type: 'highlights', reviewedCode: 5, items: [item(1, 1)],
        });
        expect(m.collections).toHaveLength(0);
    });

    it('an empty items list clears the collection', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [item(1, 1)]));
        deliver(highlights(CODE, []));
        const c = m.collections[0];
        expect(m.collections).toHaveLength(1);
        expect(c.clear.mock.calls.length + c.set.mock.calls.filter(call => call[0].length === 0).length).toBeGreaterThan(0);
    });

    it('a second highlights replaces the first (one collection, set again)', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [item(1, 1)]));
        deliver(highlights(CODE, [item(3, 4)]));
        expect(m.collections).toHaveLength(1);
        expect(m.collections[0].set).toHaveBeenCalledTimes(2);
        expect(lines(lastSet(m))).toEqual([[3, 4]]);
    });

    it('re-applies the last highlights, re-mapped, on attach to a new model', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [item(2, 2)]));
        const b = makeModel('new\n' + CODE);
        m.fireCreate(b);
        m.setEditorModel(b);
        expect(lines(lastSet(m))).toEqual([[3, 3]]);
    });

    it('ignores highlights from another window or origin, or the wrong source', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [item(1, 1)]), {source: {}});
        deliver(highlights(CODE, [item(1, 1)]), {origin: 'https://evil.example'});
        deliver({...highlights(CODE, [item(1, 1)]), source: 'coding-interview-copilot-bridge'});
        deliver({
            source: relay, type: 'reveal', start: 1, end: 1,
        }, {origin: 'https://evil.example'});
        expect(m.collections).toHaveLength(0);
        expect(m.editor.revealLinesInCenterIfOutsideViewport).not.toHaveBeenCalled();
    });

    const reveal = (start: unknown, end: unknown, reviewedAt: unknown = 1) => ({
        source: relay, type: 'reveal', reviewedAt, start, end,
    });

    it('reveal for another review (reviewedAt mismatch or missing) calls nothing on the editor', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [], 1));
        m.editorCalls.length = 0;
        deliver(reveal(2, 3, 2));
        const {reviewedAt: _omitted, ...noIdentity} = reveal(2, 3);
        deliver(noIdentity);
        deliver(reveal(2, 3, '1'));
        expect(m.editorCalls).toEqual([]);
        deliver(highlights(CODE, [], 2));
        m.editorCalls.length = 0;
        deliver(reveal(2, 3, 1));
        expect(m.editorCalls).toEqual([]);
        deliver(reveal(2, 3, 2));
        expect(m.editor.revealLinesInCenterIfOutsideViewport.mock.calls).toEqual([[2, 3]]);
    });

    it('ignores highlights without a numeric reviewedAt', () => {
        const {m, deliver} = setup();
        const {reviewedAt: _omitted, ...noIdentity} = highlights(CODE, [item(1, 1)]);
        deliver(noIdentity);
        deliver(highlights(CODE, [item(1, 1)], NaN));
        deliver(highlights(CODE, [item(1, 1)], '1'));
        expect(m.collections).toHaveLength(0);
    });

    it('reveal calls revealLinesInCenterIfOutsideViewport and nothing else on the editor', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, []));
        m.editorCalls.length = 0;
        deliver(reveal(2, 3));
        expect(m.editor.revealLinesInCenterIfOutsideViewport.mock.calls).toEqual([[2, 3]]);
        expect(new Set(m.editorCalls)).toEqual(new Set(['getModel', 'revealLinesInCenterIfOutsideViewport']));
    });

    it('reveal maps its range onto the live text: 2 lines inserted above moves 3-4 to 5-6', () => {
        const {a, m, deliver} = setup();
        deliver(highlights(CODE, []));
        a._edit('x\ny\n' + CODE);
        deliver(reveal(3, 4));
        expect(m.editor.revealLinesInCenterIfOutsideViewport.mock.calls).toEqual([[5, 6]]);
    });

    it('reveal of an edited range calls nothing on the editor', () => {
        const {a, m, deliver} = setup();
        deliver(highlights(CODE, []));
        a._edit('a\nb\nC\nd\ne');
        m.editorCalls.length = 0;
        deliver(reveal(2, 3));
        deliver(reveal(4, 99)); // Past the reviewed code's end: unmappable
        expect(m.editorCalls).toEqual([]);
    });

    it('reveal before any highlights calls nothing on the editor', () => {
        const {m, deliver} = setup();
        m.editorCalls.length = 0;
        deliver(reveal(2, 3));
        expect(m.editorCalls).toEqual([]);
    });

    it('reveal clamps the mapped range to the model line count (defensive)', () => {
        const {a, m, deliver} = setup();
        deliver(highlights(CODE, []));
        // The mapper never yields lines past the end; force a disagreement to exercise the clamp.
        a.getLineCount = () => 3;
        deliver(reveal(2, 5));
        deliver(reveal(4, 5));
        expect(m.editor.revealLinesInCenterIfOutsideViewport.mock.calls).toEqual([[2, 3], [3, 3]]);
    });

    it('rejects a reveal with non-integer or invalid lines', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, []));
        deliver(reveal(1.5, 2));
        deliver(reveal(0, 2));
        deliver(reveal(3, 2));
        deliver(reveal('1', 2));
        expect(m.editor.revealLinesInCenterIfOutsideViewport).not.toHaveBeenCalled();
    });

    it('highlight and reveal paths never call a mutator (fake throws MUTATION)', () => {
        const {a, m, deliver} = setup();
        expect(() => {
            deliver(highlights(CODE, [item(1, 2)]));
            a._edit('z\n' + CODE);
            deliver(highlights(CODE, [item(1, 2)]));
            deliver({
                source: relay, type: 'reveal', reviewedAt: 1, start: 1, end: 2,
            });
            deliver(highlights(CODE, []));
            const b = makeModel(CODE);
            m.fireCreate(b);
            m.setEditorModel(b);
            vi.advanceTimersByTime(2000);
        }).not.toThrow();
        expect(m.editorCalls.filter(c => !['getModel', 'onDidChangeModel', 'createDecorationsCollection', 'revealLinesInCenterIfOutsideViewport'].includes(c))).toEqual([]);
    });
});

describe('bridge hover', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => vi.useRealTimers());

    const hover = (start: unknown, end: unknown, reviewedAt: unknown = 1) => ({
        source: relay, type: 'hover', reviewedAt, start, end,
    });
    const unhover = (reviewedAt: unknown = 1) => ({
        source: relay, type: 'hover', reviewedAt, start: null,
    });
    const isActive = (d: any) => String(d.options.className).includes('cic-active');
    // The hover's own collection: the one whose sets carry the active class (never mixed with issue decorations).
    const hoverOf = (m: ReturnType<typeof makeMonaco>) => {
        const found = m.collections.filter(c => c.set.mock.calls.some(call => (call[0] as any[]).some(d => isActive(d))));
        expect(found.length).toBeLessThanOrEqual(1);
        expect(found.every(c => c.set.mock.calls.every(call => (call[0] as any[]).every(d => isActive(d))))).toBe(true);
        return found.at(0);
    };

    // What the hover collection shows now: its last set, or nothing if a clear came after it.
    const shown = (m: ReturnType<typeof makeMonaco>) => {
        const c = hoverOf(m);
        if (!c) {
            return null;
        }

        const lastSetAt = c.set.mock.invocationCallOrder.at(-1) ?? -1;
        const lastClearAt = c.clear.mock.invocationCallOrder.at(-1) ?? -1;
        return lastClearAt > lastSetAt ? [] : c.set.mock.calls.at(-1)![0] as any[];
    };

    it('adds one stronger, whole-line decoration in its own collection, in the issue colour', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [item(2, 3), item(5, 5, {severity: 'error'})]));
        const issueSets = m.collections[0].set.mock.calls.length;
        deliver(hover(5, 5));
        expect(m.collections).toHaveLength(2);
        expect(m.collections[0].set.mock.calls).toHaveLength(issueSets); // Issue decorations untouched
        expect(m.collections[0].clear).not.toHaveBeenCalled();
        expect(shown(m)).toEqual([{
            range: {
                startLineNumber: 5, startColumn: 1, endLineNumber: 5, endColumn: 1,
            },
            options: {
                isWholeLine: true,
                className: 'cic-active cic-error',
                linesDecorationsClassName: 'cic-bar-active cic-error',
            },
        }]);
        deliver(hover(2, 3));
        expect(lines(shown(m)!)).toEqual([[2, 3]]);
        expect(shown(m)![0].options.className).toBe('cic-active cic-warning');
        expect(m.collections).toHaveLength(2); // Reused
    });

    it('a range that is no issue (a question line chip) gets the neutral colour; integrity its own', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [item(1, 1, {severity: 'info', category: 'integrity'})]));
        deliver(hover(4, 4));
        expect(shown(m)![0].options.className).toBe('cic-active cic-ref');
        deliver(hover(1, 1));
        expect(shown(m)![0].options.className).toBe('cic-active cic-integrity');
    });

    it('works for a review with no issues (question chips only)', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, []));
        deliver(hover(2, 2));
        expect(lines(shown(m)!)).toEqual([[2, 2]]);
    });

    it('a clear removes it, whatever review it names', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [item(2, 3)]));
        deliver(hover(2, 3));
        deliver(unhover(99));
        expect(shown(m)).toEqual([]);
    });

    it('maps the range onto the live text', () => {
        const {a, m, deliver} = setup();
        deliver(highlights(CODE, [item(3, 4)]));
        a._edit('x\ny\n' + CODE);
        deliver(hover(3, 4));
        expect(lines(shown(m)!)).toEqual([[5, 6]]);
    });

    it('a hover on an edited or unmappable range shows nothing', () => {
        const {a, m, deliver} = setup();
        deliver(highlights(CODE, [item(2, 3)]));
        deliver(hover(4, 4));
        a._edit('a\nb\nC\nd\ne');
        deliver(hover(2, 3));
        expect(shown(m)).toEqual([]);
        deliver(hover(4, 99));
        expect(shown(m)).toEqual([]);
    });

    it('ignores a hover for another review, before any highlights, or with invalid lines', () => {
        const {m, deliver} = setup();
        deliver(hover(2, 3));
        deliver(highlights(CODE, [item(2, 3)], 1));
        deliver(hover(2, 3, 2));
        deliver(hover(2, 3, '1'));
        deliver(hover(0, 1));
        deliver(hover(1.5, 2));
        deliver(hover(3, 2));
        deliver(hover('1', 2));
        deliver(hover(1, undefined));
        deliver({source: relay, type: 'hover', reviewedAt: 1});
        expect(hoverOf(m)).toBeUndefined();
    });

    it('ignores a hover from another window or origin', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [item(2, 3)]));
        deliver(hover(2, 3), {source: {}});
        deliver(hover(2, 3), {origin: 'https://evil.example'});
        expect(hoverOf(m)).toBeUndefined();
    });

    it('new highlights for another review clear it; the same review keeps it', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [item(2, 3)], 1));
        deliver(hover(2, 3));
        deliver(highlights(CODE, [item(2, 3)], 1)); // Re-sent on subscribe/hello
        expect(lines(shown(m)!)).toEqual([[2, 3]]);
        deliver(highlights(CODE, [item(2, 3)], 2));
        expect(shown(m)).toEqual([]);
        deliver(hover(2, 3, 1)); // The old review is gone
        expect(shown(m)).toEqual([]);
    });

    it('highlights turned off (empty items) clear it', () => {
        const {m, deliver} = setup();
        deliver(highlights(CODE, [item(2, 3)], 1));
        deliver(hover(2, 3));
        deliver(highlights(CODE, [], 1));
        expect(shown(m)).toEqual([]);
    });

    it('follows the model into a new editor model, and clears on stop', () => {
        const a = makeModel(CODE);
        const m = makeMonaco([a], a);
        const w = makeWin(m.monaco);
        const stop = startBridge(w.win);
        w.deliver(highlights(CODE, [item(2, 2)]));
        w.deliver(hover(2, 2));
        const b = makeModel('new\n' + CODE);
        m.fireCreate(b);
        m.setEditorModel(b);
        expect(lines(shown(m)!)).toEqual([[3, 3]]);
        stop();
        expect(shown(m)).toEqual([]);
    });

    it('never scrolls, moves the cursor, focuses or calls a mutator (fake throws MUTATION)', () => {
        const {a, m, deliver} = setup();
        deliver(highlights(CODE, [item(1, 2)]));
        m.editorCalls.length = 0;
        expect(() => {
            deliver(hover(1, 2));
            a._edit('z\n' + CODE);
            deliver(hover(1, 2));
            deliver(unhover());
            deliver(hover(1, 2));
            vi.advanceTimersByTime(2000);
        }).not.toThrow();
        expect(m.editor.revealLinesInCenterIfOutsideViewport).not.toHaveBeenCalled();
        expect(new Set(m.editorCalls)).toEqual(new Set(['getModel', 'createDecorationsCollection']));
    });

    it('posts nothing to the page for a hover', () => {
        const {deliver, postMessage} = setup();
        deliver(highlights(CODE, [item(1, 2)]));
        postMessage.mockClear();
        deliver(hover(1, 2));
        deliver(unhover());
        expect(postMessage).not.toHaveBeenCalled();
    });
});

describe('ensureStyle', () => {
    it('updates a <style> an older build left behind, so the newer rules (e.g. the hovered line) apply', () => {
        const doc = document.implementation.createHTMLDocument('pad');
        const stale = doc.createElement('style');
        stale.id = 'cic-highlight-style';
        stale.textContent = '.cic-line.cic-info { background-color: red; }';
        doc.head.append(stale);
        ensureStyle(doc);
        const styles = doc.querySelectorAll('style');
        expect(styles).toHaveLength(1);
        expect(styles[0].textContent).toContain('.cic-active.cic-info');
    });

    it('adds one <style> to the head, however often it is called', () => {
        const doc = document.implementation.createHTMLDocument('pad');
        ensureStyle(doc);
        ensureStyle(doc);
        const styles = doc.querySelectorAll('style');
        expect(styles).toHaveLength(1);
        expect(styles[0].id).toBe('cic-highlight-style');
        expect(styles[0].parentElement).toBe(doc.head);
        expect(styles[0].textContent).toContain('.cic-line.cic-integrity');
        expect(styles[0].textContent).toContain('.cic-bar.cic-error');
    });

    it('uses a neutral slate for info, stronger tints on a dark editor and a gap between adjacent bars', () => {
        const doc = document.implementation.createHTMLDocument('pad');
        ensureStyle(doc);
        const css = doc.querySelector('style')!.textContent;
        expect(css).toContain('.cic-line.cic-info { background-color: rgba(100, 116, 139, 0.14); }');
        expect(css).toContain('.cic-bar.cic-info { background-color: rgb(100, 116, 139); }');
        expect(css).toContain('.monaco-editor.vs-dark .cic-line.cic-error { background-color: rgba(220, 38, 38, 0.24); }');
        expect(css).toMatch(/\.cic-bar \{[^}]*height: calc\(100% - 2px\) !important;[^}]*margin-top: 1px/u);
    });

    it('styles the hovered line clearly stronger than an issue tint, in light and dark', () => {
        const doc = document.implementation.createHTMLDocument('pad');
        ensureStyle(doc);
        const css = doc.querySelector('style')!.textContent;
        const alpha = (selector: string) => {
            const at = css.indexOf(`${selector} { background-color: rgba(`);
            expect(at, selector).toBeGreaterThanOrEqual(0);
            const rule = css.slice(at, css.indexOf('}', at));
            return Number(/, (?<alpha>[\d.]+)\);/u.exec(rule)?.groups?.alpha);
        };

        for (const kind of ['error', 'warning', 'info', 'integrity']) {
            expect(alpha(`.cic-active.cic-${kind}`)).toBeGreaterThanOrEqual(2 * alpha(`.cic-line.cic-${kind}`));
            expect(alpha(`.monaco-editor.vs-dark .cic-active.cic-${kind}`)).toBeGreaterThanOrEqual(1.5 * alpha(`.monaco-editor.vs-dark .cic-line.cic-${kind}`));
            expect(css).toContain(`.cic-bar-active.cic-${kind} {`);
        }

        expect(alpha('.cic-active.cic-ref')).toBeGreaterThan(0);
        expect(css).toMatch(/\.cic-active\.cic-error \{[^}]*box-shadow: inset/u);
    });
});

describe('bridge on a CodeMirror pad (no window.monaco)', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        installResizeObserver();
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    const LONG = Array.from({length: 20}, (_, n) => `line ${n + 1}`).join('\n');
    const hover = (start: unknown, end: unknown, reviewedAt: unknown = 1) => ({
        source: relay, type: 'hover', reviewedAt, start, end,
    });
    const reveal = (start: unknown, end: unknown, reviewedAt: unknown = 1) => ({
        source: relay, type: 'reveal', reviewedAt, start, end,
    });

    function setupCm6(code = LONG) {
        const w = makeWin(undefined);
        const f = makeCm6(w.win.document, code);
        const stop = startBridge(w.win);
        return {f, stop, ...w};
    }

    it('posts a snapshot of a CodeMirror 6 view on start, then debounced snapshots of its changes', async () => {
        const {f, postMessage} = setupCm6('x = 1');
        expect(msgs(postMessage)).toEqual([{
            source: 'coding-interview-copilot-bridge',
            type: 'snapshot',
            snapshot: {
                code: 'x = 1', language: 'python', versionId: 1, capturedAt: 1000,
            },
        }]);
        postMessage.mockClear();
        f._edit('x = 12');
        await vi.advanceTimersByTimeAsync(749);
        expect(postMessage).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(msgs(postMessage).map(m => [m.snapshot.code, m.snapshot.versionId])).toEqual([['x = 12', 2]]);
    });

    it('finds a CodeMirror 6 view that appears after the bridge started and applies earlier highlights', () => {
        const {win, postMessage, deliver} = makeWin(undefined);
        startBridge(win);
        deliver(highlights('late', [item(1, 1)]));
        vi.advanceTimersByTime(3000);
        const f = makeCm6(win.document, 'late');
        vi.advanceTimersByTime(1000);
        expect(msgs(postMessage).map(m => m.snapshot.code)).toEqual(['late']);
        expect(f.boxes()).toEqual([[0, 20, 'cic-line cic-warning']]);
        vi.advanceTimersByTime(60_000);
        expect(postMessage).toHaveBeenCalledTimes(1);
    });

    it('applies highlights mapped onto the edited text, and re-maps them when the text changes', async () => {
        const {f, deliver, win} = setupCm6();
        f._edit('new 1\nnew 2\n' + LONG);
        await vi.advanceTimersByTimeAsync(0);
        deliver(highlights(LONG, [item(2, 3), item(5, 5, {severity: 'error'})]));
        // Lines 2-3 and 5 are now 4-5 and 7 (20 px each, from 0).
        expect(f.boxes()).toEqual([[60, 40, 'cic-line cic-warning'], [120, 20, 'cic-line cic-error']]);
        expect(win.document.querySelectorAll('style#cic-highlight-style')).toHaveLength(1);
        f._edit(LONG.replace('line 5', 'line five'));
        await vi.advanceTimersByTimeAsync(0);
        expect(f.boxes()).toEqual([[20, 40, 'cic-line cic-warning']]); // Line 5 changed: dropped
    });

    it('hovers only for the review whose highlights it holds', () => {
        const {f, deliver} = setupCm6();
        deliver(highlights(LONG, [item(2, 3)], 7));
        deliver(hover(2, 3, 6));
        expect(f.boxes().filter(b => String(b[2]).includes('cic-active'))).toEqual([]);
        deliver(hover(2, 3, 7));
        expect(f.boxes().filter(b => String(b[2]).includes('cic-active'))).toEqual([[20, 40, 'cic-active cic-warning']]);
        deliver(hover(null, null, 6));
        expect(f.boxes().filter(b => String(b[2]).includes('cic-active'))).toEqual([]);
    });

    it('reveals only for the review whose highlights it holds, on the mapped lines', async () => {
        const {f, deliver} = setupCm6();
        f._edit('new 1\nnew 2\n' + LONG);
        await vi.advanceTimersByTimeAsync(0);
        deliver(reveal(13, 14, 7)); // No highlights yet
        deliver(highlights(LONG, [item(13, 14)], 7));
        deliver(reveal(13, 14, 6));
        expect(f.scrollDOM.scrollTop).toBe(0);
        deliver(reveal(13, 14, 7)); // Now lines 15-16: 280..320, centred in 100 px
        expect(f.scrollDOM.scrollTop).toBe(250);
    });

    it('drives a CodeMirror 5 instance: snapshot, highlights and reveal', () => {
        const {win, postMessage, deliver} = makeWin(undefined);
        const f = makeCm5(win.document, LONG, {name: 'python'});
        startBridge(win);
        expect(msgs(postMessage)[0].snapshot).toEqual({
            code: LONG, language: 'python', versionId: 1, capturedAt: 1000,
        });
        deliver(highlights(LONG, [item(2, 2)]));
        deliver(hover(2, 2));
        expect(f.classes()).toEqual(['2|background|cic-active cic-warning', '2|background|cic-line cic-warning']);
        deliver(reveal(2, 2));
        expect(f.cm.scrollIntoView.mock.calls).toEqual([[{from: {line: 1, ch: 0}, to: {line: 1, ch: 0}}, 40]]);
    });

    it('stop removes the overlay and the change listener', async () => {
        const {
            f, deliver, postMessage, stop,
        } = setupCm6();
        deliver(highlights(LONG, [item(2, 3)]));
        postMessage.mockClear();
        stop();
        expect(f.scrollDOM.querySelector('.cic-overlay')).toBeNull();
        f._edit('after stop');
        await vi.advanceTimersByTimeAsync(5000);
        expect(postMessage).not.toHaveBeenCalled();
    });

    it('posts no-editor after the poll limit when the page has no editor at all', () => {
        const {win, postMessage} = makeWin(undefined);
        const content = win.document.createElement('div');
        content.className = 'cm-content'; // Looks like CodeMirror 6, but no view is reachable
        win.document.body.append(content);
        startBridge(win);
        vi.advanceTimersByTime(29_999);
        expect(postMessage).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(msgs(postMessage)).toEqual([{source: 'coding-interview-copilot-bridge', type: 'no-editor'}]);
    });
});
