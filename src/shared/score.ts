/**
Clamp to [1, 6] and round to the nearest 0.5 (halves round up); NaN -> 1.
*/
export function normalizeScore(raw: number): number {
    if (Number.isNaN(raw)) {
        return 1;
    }

    const clamped = Math.min(6, Math.max(1, raw));
    return Math.round(clamped * 2) / 2;
}

export type Band = 'weak' | 'mixed' | 'solid' | 'strong';

/**
The word for a score: up to 2 weak, up to 3.5 mixed, up to 4.5 solid, above that strong.
*/
export function bandOf(score: number): Band {
    if (score <= 2) {
        return 'weak';
    }

    if (score <= 3.5) {
        return 'mixed';
    }

    return score <= 4.5 ? 'solid' : 'strong';
}
