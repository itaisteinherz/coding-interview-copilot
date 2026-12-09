import type {ScoreScale} from './score.js';

export type SparklineGeometry = {
    width: number;
    height: number;
    /**
    Flat dashed baseline when there are no scores, or a single score with no pending point.
    */
    baseline: {x1: string; y1: string; x2: string; y2: string} | null;
    /**
    SVG polyline `points` attribute when there are 2+ scores.
    */
    polyline: string | null;
    /**
    Dashed connector and hollow point while a next review is running.
    */
    pending: {x1: string; y1: string; x2: string; y2: string; cx: string; cy: string} | null;
    /**
    The last recorded score dot, or null when `scores` is empty.
    */
    lastPoint: {cx: string; cy: string; score: number} | null;
};

/**
Computes SVG coordinates for a score sparkline across `width` × `height`.
*/
export function sparklineGeometry(
    scores: readonly number[],
    scale: ScoreScale,
    {width, height, isPending = false}: {width: number; height: number; isPending?: boolean},
): SparklineGeometry {
    const last = scores.at(-1);
    if (last === undefined) {
        const mid = String(height / 2);
        return {
            width,
            height,
            baseline: {
                x1: '3', y1: mid, x2: String(width - 3), y2: mid,
            },
            polyline: null,
            pending: null,
            lastPoint: null,
        };
    }

    const span = scale.max === scale.min ? 1 : scale.max - scale.min;
    const yOf = (score: number) => (height - 3 - (((score - scale.min) / span) * (height - 6))).toFixed(1);
    const slots = scores.length + (isPending ? 1 : 0);
    const xOf = (i: number) => (slots <= 1 ? width - 5 : 3 + (i * (width - 8) / (slots - 1))).toFixed(1);
    const lastX = xOf(scores.length - 1);
    const lastY = yOf(last);

    return {
        width,
        height,
        baseline: slots === 1
            ? {
                x1: '3', y1: lastY, x2: xOf(0), y2: lastY,
            }
            : null,
        polyline: scores.length > 1 ? scores.map((s, i) => `${xOf(i)},${yOf(s)}`).join(' ') : null,
        pending: isPending
            ? {
                x1: lastX, y1: lastY, x2: xOf(scores.length), y2: lastY, cx: xOf(scores.length), cy: lastY,
            }
            : null,
        lastPoint: {cx: lastX, cy: lastY, score: last},
    };
}
