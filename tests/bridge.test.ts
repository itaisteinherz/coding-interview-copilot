import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {startBridge} from '../src/page/bridge.js';
import {makeModel, makeMonaco} from './fake-monaco.js';

function makeWin(monaco?: unknown) {
    const postMessage = vi.fn();
    const listeners = new Set<(event: any) => void>();
    const win = {
        monaco,
        postMessage,
        location: {origin: 'https://rustpad.io'},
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
