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
