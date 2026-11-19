import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {HOVER_DELAY_MS, HoverSender} from '../src/sidepanel/hover.js';

describe('HoverSender', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => vi.useRealTimers());

    const make = () => {
        const sent: Array<{start: number; end: number} | null> = [];
        const h = new HoverSender(lines => {
            sent.push(lines);
        }, {
            setTimeout: (f, ms) => setTimeout(f, ms),
            clearTimeout(id) {
                clearTimeout(id as ReturnType<typeof setTimeout>);
            },
        });
        return {h, sent};
    };

    it('sends enter, then null on leave, after a short delay', () => {
        const {h, sent} = make();
        h.set('pointer', {start: 2, end: 3});
        expect(sent).toEqual([]);
        vi.advanceTimersByTime(HOVER_DELAY_MS);
        expect(sent).toEqual([{start: 2, end: 3}]);
        h.set('pointer', null);
        vi.advanceTimersByTime(HOVER_DELAY_MS);
        expect(sent).toEqual([{start: 2, end: 3}, null]);
    });

    it('coalesces a sweep over many rows into the final one', () => {
        const {h, sent} = make();
        for (let i = 1; i <= 20; i++) {
            h.set('pointer', {start: i, end: i});
            h.set('pointer', null);
        }

        h.set('pointer', {start: 21, end: 22});
        vi.advanceTimersByTime(HOVER_DELAY_MS);
        expect(sent).toEqual([{start: 21, end: 22}]);
    });

    it('sends nothing when nothing changed (leave then re-enter the same row, or a stray leave)', () => {
        const {h, sent} = make();
        h.set('pointer', null);
        vi.advanceTimersByTime(HOVER_DELAY_MS);
        expect(sent).toEqual([]);
        h.set('pointer', {start: 4, end: 4});
        vi.advanceTimersByTime(HOVER_DELAY_MS);
        h.set('pointer', null);
        h.set('pointer', {start: 4, end: 4});
        vi.advanceTimersByTime(HOVER_DELAY_MS);
        expect(sent).toEqual([{start: 4, end: 4}]);
    });

    it('the pointer wins over focus; focus shows again when the pointer leaves', () => {
        const {h, sent} = make();
        h.set('focus', {start: 1, end: 1});
        vi.advanceTimersByTime(HOVER_DELAY_MS);
        h.set('pointer', {start: 5, end: 6});
        vi.advanceTimersByTime(HOVER_DELAY_MS);
        h.set('pointer', null);
        vi.advanceTimersByTime(HOVER_DELAY_MS);
        h.set('focus', null);
        vi.advanceTimersByTime(HOVER_DELAY_MS);
        expect(sent).toEqual([{start: 1, end: 1}, {start: 5, end: 6}, {start: 1, end: 1}, null]);
    });

    it('reset clears at once, and only if something is shown', () => {
        const {h, sent} = make();
        h.reset();
        expect(sent).toEqual([]);
        h.set('pointer', {start: 2, end: 2});
        vi.advanceTimersByTime(HOVER_DELAY_MS);
        h.set('focus', {start: 3, end: 3});
        h.reset();
        expect(sent).toEqual([{start: 2, end: 2}, null]);
        vi.advanceTimersByTime(HOVER_DELAY_MS);
        expect(sent).toEqual([{start: 2, end: 2}, null]); // The pending change was dropped
    });
});
