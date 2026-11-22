import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {cachedRead} from '../src/background/service-worker.js';

describe('cachedRead', () => {
    it('reads once until reset, and gives each caller its own copy', async () => {
        const read = vi.fn(async () => ({n: read.mock.calls.length}));
        const c = cachedRead(read);
        const [a, b] = await Promise.all([c.get(), c.get()]);
        expect(read).toHaveBeenCalledTimes(1);
        a.n = 99;
        expect(b.n).toBe(1);
        await expect(c.get()).resolves.toEqual({n: 1});
        c.reset();
        await expect(c.get()).resolves.toEqual({n: 2});
        expect(read).toHaveBeenCalledTimes(2);
    });

    it('does not keep a failed read', async () => {
        const read = vi.fn<() => Promise<number>>().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(7);
        const c = cachedRead(read);
        await expect(c.get()).rejects.toThrow('boom');
        await expect(c.get()).resolves.toBe(7);
    });
});
