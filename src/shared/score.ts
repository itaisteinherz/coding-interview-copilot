/**
The range reviews score in: whole numbers, 0 <= min < max <= 100, at least 2 points apart.
*/
export type ScoreScale = {min: number; max: number};

export const DEFAULT_SCALE: ScoreScale = {min: 1, max: 5};
export const isSameScale = (a: ScoreScale, b: ScoreScale): boolean => a.min === b.min && a.max === b.max;

export function parseScale(min: number, max: number): ScoreScale | {error: string} {
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) {
        return {error: 'Scores must be whole numbers.'};
    }

    if (min < 0) {
        return {error: 'The lowest score must be 0 or more.'};
    }

    if (max > 100) {
        return {error: 'The highest score must be 100 or less.'};
    }

    return max - min >= 2 ? {min, max} : {error: 'The range must span at least 2 points.'};
}

/**
Half points on a range of up to 10 points, whole points on a wider one.
*/
export const scoreStep = (scale: ScoreScale): number => (scale.max - scale.min <= 10 ? 0.5 : 1);

/**
The least a readability problem lowers the score: 10% of the range, rounded to the step and at least one step
(0.5 on 1-6 and 1-5, 10 on 0-100), so rounding to whole points cannot undo it.
*/
export function scorePenalty(scale: ScoreScale): number {
    const step = scoreStep(scale);
    return Math.max(step, Math.round((scale.max - scale.min) * 0.1 / step) * step);
}

/**
Clamp to the scale and round to its step (halves round up); NaN -> min.
*/
export function normalizeScore(raw: number, scale: ScoreScale): number {
    if (Number.isNaN(raw)) {
        return scale.min;
    }

    const clamped = Math.min(scale.max, Math.max(scale.min, raw));
    const step = scoreStep(scale);
    return Math.round(clamped / step) * step;
}

export type Band = 'weak' | 'mixed' | 'solid' | 'strong';

/**
The word for a score by its place in the range. The bounds are the old 1-6 bands (up to 2 weak, up to 3.5 mixed,
up to 4.5 solid, above that strong) as fractions of that range, so a 1-6 scale bands exactly as before.
*/
export function bandOf(score: number, scale: ScoreScale): Band {
    const f = (score - scale.min) / (scale.max - scale.min);
    if (f <= 0.2) {
        return 'weak';
    }

    if (f <= 0.5) {
        return 'mixed';
    }

    return f <= 0.7 ? 'solid' : 'strong';
}

export type ScoreDelta = {text: string; dir: 'up' | 'down' | 'flat'; word: string};

/**
Scores are whole or half points: "▲1", "▼0.5", "="; `word` says it before the earlier score ("Up from 3").
*/
export function deltaText(from: number, to: number): ScoreDelta {
    const d = to - from;
    if (d === 0) {
        return {text: '=', dir: 'flat', word: 'Same as'};
    }

    return d > 0 ? {text: `▲${d}`, dir: 'up', word: 'Up from'} : {text: `▼${-d}`, dir: 'down', word: 'Down from'};
}
