import {
    afterEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {isBridgeMessage, parseWorkerToTab, startRelay} from '../src/content/relay.js';

const snapshot = {
    code: 'x = 1', language: 'python', versionId: 3, capturedAt: 1000,
};
const good = {source: 'coding-interview-copilot-bridge', type: 'snapshot', snapshot};

describe('isBridgeMessage', () => {
    it('accepts valid snapshot and no-editor messages', () => {
        expect(isBridgeMessage(good)).toBe(true);
        expect(isBridgeMessage({source: 'coding-interview-copilot-bridge', type: 'no-editor'})).toBe(true);
    });
    it.each([
        ['null', null],
        ['non-object', 'hi'],
        ['wrong source', {...good, source: 'other'}],
        ['unknown type', {...good, type: 'weird'}],
        ['missing snapshot', {source: 'coding-interview-copilot-bridge', type: 'snapshot'}],
        ['non-string code', {...good, snapshot: {...snapshot, code: 5}}],
        ['non-string language', {...good, snapshot: {...snapshot, language: undefined}}],
        ['non-finite versionId', {...good, snapshot: {...snapshot, versionId: NaN}}],
        ['non-number versionId', {...good, snapshot: {...snapshot, versionId: '3'}}],
        ['non-finite capturedAt', {...good, snapshot: {...snapshot, capturedAt: Infinity}}],
    ])('rejects %s', (_n, v) => {
        expect(isBridgeMessage(v)).toBe(false);
    });
});

describe('startRelay', () => {
    let stop: (() => void) | undefined;
    afterEach(() => stop?.());

    const dispatch = (data: unknown, init: Partial<MessageEventInit> = {}) => {
        window.dispatchEvent(
            new MessageEvent('message', {
                data, source: window, origin: window.location.origin, ...init,
            }),
        );
    };

    it('a second relay on the same window is inert (one forward)', () => {
        const send = vi.fn();
        stop = startRelay(window, send);
        const stop2 = startRelay(window, send);
        send.mockClear(); // Drop the hello
        dispatch(good);
        expect(send).toHaveBeenCalledTimes(1);
        stop2();
        dispatch(good);
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('forwards a rebuilt snapshot, dropping page-supplied extra fields', () => {
        const send = vi.fn();
        stop = startRelay(window, send);
        send.mockClear();
        dispatch({...good, snapshot: {...snapshot, extra: '<script>', nested: {x: 1}}});
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toEqual({kind: 'snapshot', snapshot});
        expect(Object.keys(send.mock.calls[0][0].snapshot).sort()).toEqual(['capturedAt', 'code', 'language', 'versionId']);
    });

    it('forwards valid snapshot and no-editor messages', () => {
        const send = vi.fn();
        stop = startRelay(window, send);
        send.mockClear();
        dispatch(good);
        dispatch({source: 'coding-interview-copilot-bridge', type: 'no-editor'});
        expect(send).toHaveBeenNthCalledWith(1, {kind: 'snapshot', snapshot});
        expect(send).toHaveBeenNthCalledWith(2, {kind: 'no-editor'});
    });

    it('ignores foreign source, foreign origin and invalid data', () => {
        const send = vi.fn();
        stop = startRelay(window, send);
        send.mockClear();
        dispatch(good, {source: null});
        dispatch(good, {origin: 'https://evil.example'});
        dispatch({...good, source: 'other'});
        expect(send).not.toHaveBeenCalled();
    });

    it('swallows async rejections and sync throws without reporting errors', async () => {
    // DispatchEvent never propagates listener exceptions; they go to the window error handler.
        const onError = vi.fn((event: ErrorEvent) => {
            event.preventDefault();
        });
        window.addEventListener('error', onError);
        const rejecting = vi.fn(() => Promise.reject(new Error('worker restarting')));
        const throwing = vi.fn(() => {
            throw new Error('Extension context invalidated');
        });
        try {
            stop = startRelay(window, rejecting);
            dispatch(good);
            stop();
            stop = startRelay(window, throwing);
            dispatch(good);
            await new Promise(r => {
                setTimeout(r, 0);
            });
            expect(rejecting).toHaveBeenCalled();
            expect(throwing).toHaveBeenCalled();
            expect(onError).not.toHaveBeenCalled();
        } finally {
            window.removeEventListener('error', onError);
        }
    });

    it('stops listening when the returned function is called', () => {
        const send = vi.fn();
        startRelay(window, send)();
        send.mockClear();
        dispatch(good);
        expect(send).not.toHaveBeenCalled();
    });
});

describe('relay resync', () => {
    it('asks the bridge for a fresh snapshot when it starts', () => {
        const post = vi.spyOn(window, 'postMessage');
        const stop = startRelay(window, vi.fn());
        try {
            expect(post).toHaveBeenCalledWith({source: 'coding-interview-copilot-relay', type: 'resync'}, window.location.origin);
        } finally {
            stop();
            post.mockRestore();
        }
    });

    it('asks the bridge for a fresh snapshot on hashchange and stops after cleanup', () => {
        const post = vi.spyOn(window, 'postMessage');
        const stop = startRelay(window, vi.fn());
        try {
            post.mockClear();
            window.dispatchEvent(new HashChangeEvent('hashchange'));
            expect(post).toHaveBeenCalledWith({source: 'coding-interview-copilot-relay', type: 'resync'}, window.location.origin);
            stop();
            post.mockClear();
            window.dispatchEvent(new HashChangeEvent('hashchange'));
            expect(post).not.toHaveBeenCalled();
        } finally {
            post.mockRestore();
        }
    });
});

describe('relay highlights plumbing', () => {
    let stop: (() => void) | undefined;
    afterEach(() => stop?.());
    const item = {
        start: 1, end: 2, severity: 'error', category: 'bug', message: 'm',
    };
    const hl = {
        kind: 'highlights', reviewedCode: 'x', reviewedAt: 7, items: [item],
    };

    function wire() {
        const send = vi.fn();
        let listener: ((m: unknown) => void) | undefined;
        const remove = vi.fn();
        const on = vi.fn((cb: (m: unknown) => void) => {
            listener = cb;
            return remove;
        });
        const posted: unknown[] = [];
        const spy = vi.spyOn(window, 'postMessage').mockImplementation(((m: unknown, o: unknown) => {
            posted.push([m, o]);
        }) as never);
        stop = startRelay(window, send, on);
        return {
            send, deliver: (m: unknown) => listener?.(m), remove, posted, spy,
        };
    }

    afterEach(() => vi.restoreAllMocks());

    it('sends hello on start', () => {
        const w = wire();
        expect(w.send).toHaveBeenCalledWith({kind: 'hello'});
    });

    it('posts a valid highlights message to the page with the page origin', () => {
        const w = wire();
        w.posted.length = 0;
        w.deliver(hl);
        expect(w.posted).toEqual([[{
            source: 'coding-interview-copilot-relay', type: 'highlights', reviewedCode: 'x', reviewedAt: 7, items: [item],
        }, window.location.origin]]);
    });

    it('posts reveal', () => {
        const w = wire();
        w.posted.length = 0;
        w.deliver({
            kind: 'reveal', reviewedAt: 7, start: 2, end: 3, extra: 'dropped',
        });
        expect(w.posted).toEqual([[{
            source: 'coding-interview-copilot-relay', type: 'reveal', reviewedAt: 7, start: 2, end: 3,
        }, window.location.origin]]);
    });

    it('posts hover and its clear, rebuilt from validated fields', () => {
        const w = wire();
        w.posted.length = 0;
        w.deliver({
            kind: 'hover', reviewedAt: 7, start: 2, end: 3, extra: 'dropped',
        });
        w.deliver({
            kind: 'hover', reviewedAt: 7, start: null, end: 3,
        });
        expect(w.posted).toEqual([
            [{
                source: 'coding-interview-copilot-relay', type: 'hover', reviewedAt: 7, start: 2, end: 3,
            }, window.location.origin],
            [{
                source: 'coding-interview-copilot-relay', type: 'hover', reviewedAt: 7, start: null,
            }, window.location.origin],
        ]);
    });

    it.each([
        ['null', null],
        ['unknown kind', {kind: 'x'}],
        ['no reviewedCode', {kind: 'highlights', reviewedAt: 1, items: []}],
        ['items not array', {
            kind: 'highlights', reviewedCode: 'x', reviewedAt: 1, items: 'no',
        }],
        ['highlights without reviewedAt', {kind: 'highlights', reviewedCode: 'x', items: []}],
        ['highlights with NaN reviewedAt', {
            kind: 'highlights', reviewedCode: 'x', reviewedAt: NaN, items: [],
        }],
        ['reveal 0', {
            kind: 'reveal', reviewedAt: 1, start: 0, end: 1,
        }],
        ['reveal end<start', {
            kind: 'reveal', reviewedAt: 1, start: 3, end: 2,
        }],
        ['reveal float', {
            kind: 'reveal', reviewedAt: 1, start: 1.5, end: 2,
        }],
        ['reveal without reviewedAt', {kind: 'reveal', start: 1, end: 2}],
        ['reveal with string reviewedAt', {
            kind: 'reveal', reviewedAt: '1', start: 1, end: 2,
        }],
        ['hover 0', {
            kind: 'hover', reviewedAt: 1, start: 0, end: 1,
        }],
        ['hover end<start', {
            kind: 'hover', reviewedAt: 1, start: 3, end: 2,
        }],
        ['hover float', {
            kind: 'hover', reviewedAt: 1, start: 1.5, end: 2,
        }],
        ['hover without end', {kind: 'hover', reviewedAt: 1, start: 1}],
        ['hover with string start', {
            kind: 'hover', reviewedAt: 1, start: '1', end: 2,
        }],
        ['hover without reviewedAt', {kind: 'hover', start: 1, end: 2}],
        ['hover clear without reviewedAt', {kind: 'hover', start: null}],
        ['hover with undefined start', {kind: 'hover', reviewedAt: 1}],
    ])('drops invalid %s', (_n, m) => {
        const w = wire();
        w.posted.length = 0;
        w.deliver(m);
        expect(w.posted).toEqual([]);
        expect(parseWorkerToTab(m)).toBeNull();
    });

    it('sanitizes items (drops bad ones)', () => {
        expect(parseWorkerToTab({
            kind: 'highlights', reviewedCode: '', reviewedAt: 0, items: [item, {bad: 1}],
        })).toEqual({
            source: 'coding-interview-copilot-relay', type: 'highlights', reviewedCode: '', reviewedAt: 0, items: [item],
        });
    });

    it('stop removes the runtime listener', () => {
        const w = wire();
        stop?.();
        stop = undefined;
        expect(w.remove).toHaveBeenCalled();
    });
});
