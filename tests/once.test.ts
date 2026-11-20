import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {claimOnce} from '../src/shared/once.js';

const KEY = '__test';
const noop = () => {
    // Nothing to stop
};

// A stop function plus a spy on it (vi.fn() itself returns a value, which a stop callback must not).
function stopSpy(impl?: () => void) {
    const spy = vi.fn(impl);
    return {
        spy,
        stop() {
            spy();
        },
    };
}

describe('claimOnce', () => {
    it('lets only one instance of the same build hold the key', () => {
        const win = {};
        const first = stopSpy();
        expect(claimOnce(win, KEY, 'b1', first.stop)).toBeTypeOf('function');
        expect(claimOnce(win, KEY, 'b1', noop)).toBeNull();
        expect(first.spy).not.toHaveBeenCalled();
    });

    it('a newer build stops the instance it replaces and takes over', () => {
        const win = {};
        let releaseOld = noop;
        const old = stopSpy(() => {
            releaseOld();
        });
        releaseOld = claimOnce(win, KEY, 'b1', old.stop)!;
        expect(claimOnce(win, KEY, 'b2', noop)).toBeTypeOf('function');
        expect(old.spy).toHaveBeenCalledTimes(1);
        // The new build now holds it: the same build again is refused.
        expect(claimOnce(win, KEY, 'b2', noop)).toBeNull();
    });

    it('a replaced instance\'s release does not free the newer holder\'s key', () => {
        const win = {};
        const releaseOld = claimOnce(win, KEY, 'b1', noop)!;
        claimOnce(win, KEY, 'b2', noop);
        releaseOld();
        expect(claimOnce(win, KEY, 'b2', noop)).toBeNull();
    });

    it('takes over from an instance whose stop throws (e.g. its extension context is gone)', () => {
        const win = {};
        claimOnce(win, KEY, 'b1', () => {
            throw new Error('Extension context invalidated');
        });
        expect(claimOnce(win, KEY, 'b2', noop)).toBeTypeOf('function');
    });

    it('cannot stop a pre-0.1.2 holder (a bare marker), so stays out of its way', () => {
        const win = {};
        Object.defineProperty(win, KEY, {value: true, configurable: true, enumerable: false});
        expect(claimOnce(win, KEY, 'b2', noop)).toBeNull();
    });

    it('frees the key on release', () => {
        const win = {};
        claimOnce(win, KEY, 'b1', noop)!();
        expect(Object.hasOwn(win, KEY)).toBe(false);
        expect(claimOnce(win, KEY, 'b1', noop)).toBeTypeOf('function');
    });
});
