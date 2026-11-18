import {describe, expect, it} from 'vitest';
import {normalizeScore} from '../src/shared/score.js';

describe('normalizeScore', () => {
    it.each([
        [4.3, 4.5],
        [4.2, 4],
        [4.25, 4.5],
        [0, 1],
        [7, 6],
        [NaN, 1],
        [5.5, 5.5],
    ])('%s -> %s', (raw, expected) => {
        expect(normalizeScore(raw)).toBe(expected);
    });
});
