import {
    afterEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {isBridgeMessage} from '../src/content/validate.js';
import {startRelay} from '../src/content/relay.js';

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
        dispatch(good);
        expect(send).toHaveBeenCalledTimes(1);
        stop2();
        dispatch(good);
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('forwards a rebuilt snapshot, dropping page-supplied extra fields', () => {
        const send = vi.fn();
        stop = startRelay(window, send);
        dispatch({...good, snapshot: {...snapshot, extra: '<script>', nested: {x: 1}}});
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toEqual({kind: 'snapshot', snapshot});
        expect(Object.keys(send.mock.calls[0][0].snapshot).sort()).toEqual(['capturedAt', 'code', 'language', 'versionId']);
    });

    it('forwards valid snapshot and no-editor messages', () => {
        const send = vi.fn();
        stop = startRelay(window, send);
        dispatch(good);
        dispatch({source: 'coding-interview-copilot-bridge', type: 'no-editor'});
        expect(send).toHaveBeenNthCalledWith(1, {kind: 'snapshot', snapshot});
        expect(send).toHaveBeenNthCalledWith(2, {kind: 'no-editor'});
    });

    it('ignores foreign source, foreign origin and invalid data', () => {
        const send = vi.fn();
        stop = startRelay(window, send);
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
});
