import {describe, expect, it} from 'vitest';
import {makeLineMapper} from '../src/shared/line-map.js';

const lines = (...rows: string[]) => rows.join('\n');
const base = lines('a', 'b', 'c', 'd', 'e', 'f');

describe('makeLineMapper, one range', () => {
    it('maps identical text to the same range', () => {
        expect(makeLineMapper(base, base)(3, 4)).toEqual({start: 3, end: 4});
    });

    it('shifts down when lines are inserted above', () => {
        const current = lines('x', 'y', 'a', 'b', 'c', 'd', 'e', 'f');
        expect(makeLineMapper(base, current)(3, 4)).toEqual({start: 5, end: 6});
    });

    it('shifts up when a line is deleted above', () => {
        expect(makeLineMapper(base, lines('a', 'c', 'd', 'e', 'f'))(3, 4)).toEqual({start: 2, end: 3});
    });

    it('returns null when a line inside the range was edited', () => {
        expect(makeLineMapper(base, lines('a', 'b', 'c', 'D', 'e', 'f'))(3, 4)).toBeNull();
    });

    it('returns null when a line was inserted inside the range', () => {
        expect(makeLineMapper(base, lines('a', 'b', 'c', 'x', 'd', 'e', 'f'))(3, 4)).toBeNull();
    });

    it('returns null for a range past the end of the reviewed text', () => {
        expect(makeLineMapper(base, base)(5, 7)).toBeNull();
    });

    it('returns null for empty current text', () => {
        expect(makeLineMapper(base, '')(1, 2)).toBeNull();
    });

    it('returns null when start is after end', () => {
        expect(makeLineMapper(base, base)(4, 3)).toBeNull();
    });

    it('returns null when start is below 1', () => {
        expect(makeLineMapper(base, base)(0, 2)).toBeNull();
    });

    it('keeps the range when a block elsewhere moves below it', () => {
        const reviewed = lines('a', 'b', 'c', 'd', 'e', 'f');
        const current = lines('c', 'd', 'e', 'f', 'a', 'b');
        expect(makeLineMapper(reviewed, current)(3, 4)).toEqual({start: 1, end: 2});
    });

    it('maps a range above a block that moved below it', () => {
        const reviewed = lines('a', 'b', 'M1', 'M2', 'e', 'f');
        const current = lines('a', 'b', 'e', 'f', 'M1', 'M2');
        expect(makeLineMapper(reviewed, current)(1, 2)).toEqual({start: 1, end: 2});
    });

    it('still maps prefix and suffix ranges on very large inputs', () => {
        const size = 2100;
        const reviewed = Array.from({length: size}, (_, i) => `line ${i + 1}`);
        const current = ['inserted', ...reviewed];
        current[1 + 1050] = 'changed';
        const map = makeLineMapper(reviewed.join('\n'), current.join('\n'));
        expect(map(10, 12)).toEqual({start: 11, end: 13});
        expect(map(2000, 2005)).toEqual({start: 2001, end: 2006});
        expect(map(1050, 1052)).toBeNull();
    });

    it('leaves an oversized middle unmapped but still maps prefix and suffix', () => {
        const size = 2100;
        const reviewed = Array.from({length: size}, (_, i) => `line ${i + 1}`);
        const current = [...reviewed];
        current[10] = 'changed top';
        current[size - 11] = 'changed bottom';
        const map = makeLineMapper(reviewed.join('\n'), current.join('\n'));
        expect(map(1, 5)).toEqual({start: 1, end: 5});
        expect(map(size - 4, size)).toEqual({start: size - 4, end: size});
        expect(map(1000, 1005)).toBeNull();
    });
});
