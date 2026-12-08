import {describe, expect, it} from 'vitest';
import {
    DEFAULT_SCALE,
    bandOf,
    deltaText,
    normalizeScore,
    parseScale,
    scoreStep,
} from '../src/shared/score.js';

const LEGACY_SCALE = {min: 1, max: 6};

describe('normalizeScore', () => {
    it.each([
        [4.3, 4.5],
        [4.2, 4],
        [4.25, 4.5],
        [0, 1],
        [7, 6],
        [NaN, 1],
        [5.5, 5.5],
    ])('1-6: %s -> %s (as before)', (raw, expected) => {
        expect(normalizeScore(raw, LEGACY_SCALE)).toBe(expected);
    });

    it.each([
        [3.3, 3.5],
        [5.4, 5],
        [0, 1],
        [NaN, 1],
    ])('1-5: %s -> %s', (raw, expected) => {
        expect(normalizeScore(raw, DEFAULT_SCALE)).toBe(expected);
    });

    it.each([
        [7.3, 7.5],
        [-1, 0],
        [11, 10],
    ])('0-10: %s -> %s (half points)', (raw, expected) => {
        expect(normalizeScore(raw, {min: 0, max: 10})).toBe(expected);
    });

    it.each([
        [73.4, 73],
        [73.5, 74],
        [120, 100],
    ])('0-100: %s -> %s (whole points)', (raw, expected) => {
        expect(normalizeScore(raw, {min: 0, max: 100})).toBe(expected);
    });
});

describe('scoreStep', () => {
    it('is 0.5 up to a span of 10, then 1', () => {
        expect(scoreStep({min: 0, max: 10})).toBe(0.5);
        expect(scoreStep({min: 1, max: 5})).toBe(0.5);
        expect(scoreStep({min: 0, max: 11})).toBe(1);
        expect(scoreStep({min: 0, max: 100})).toBe(1);
    });
});

describe('bandOf', () => {
    it.each([
        [1, 'weak'],
        [2, 'weak'],
        [2.5, 'mixed'],
        [3.5, 'mixed'],
        [4, 'solid'],
        [4.5, 'solid'],
        [5, 'strong'],
        [6, 'strong'],
    ])('1-6: %s is %s (as before)', (score, band) => {
        expect(bandOf(score, LEGACY_SCALE)).toBe(band);
    });

    it.each([
        [1.5, 'weak'],
        [2, 'mixed'],
        [3, 'mixed'],
        [3.5, 'solid'],
        [4, 'strong'],
        [5, 'strong'],
    ])('1-5: %s is %s', (score, band) => {
        expect(bandOf(score, DEFAULT_SCALE)).toBe(band);
    });

    it.each([
        [2, 'weak'],
        [2.5, 'mixed'],
        [5, 'mixed'],
        [7, 'solid'],
        [7.5, 'strong'],
    ])('0-10: %s is %s', (score, band) => {
        expect(bandOf(score, {min: 0, max: 10})).toBe(band);
    });
});

describe('parseScale', () => {
    it('accepts a whole-number range from 0 to 100 spanning at least 2 points', () => {
        expect(parseScale(1, 5)).toEqual({min: 1, max: 5});
        expect(parseScale(0, 100)).toEqual({min: 0, max: 100});
        expect(parseScale(3, 5)).toEqual({min: 3, max: 5});
    });

    it.each([
        [1.5, 5, 'Scores must be whole numbers.'],
        [NaN, 5, 'Scores must be whole numbers.'],
        [-1, 5, 'The lowest score must be 0 or more.'],
        [1, 101, 'The highest score must be 100 or less.'],
        [4, 5, 'The range must span at least 2 points.'],
        [5, 1, 'The range must span at least 2 points.'],
    ])('%s-%s: %s', (min, max, error) => {
        expect(parseScale(min, max)).toEqual({error});
    });
});

describe('deltaText', () => {
    it('reports upward, downward and flat score changes', () => {
        expect(deltaText(2, 3.5)).toEqual({text: '▲1.5', dir: 'up', word: 'Up from'});
        expect(deltaText(4, 3)).toEqual({text: '▼1', dir: 'down', word: 'Down from'});
        expect(deltaText(3.5, 3.5)).toEqual({text: '=', dir: 'flat', word: 'Same as'});
    });
});
