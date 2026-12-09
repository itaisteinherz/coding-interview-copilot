import type {ScoreScale} from '../shared/score.js';

const two = (n: number) => String(n).padStart(2, '0');

/**
Local wall-clock time, HH:MM:SS.
*/
export function formatClockTime(at: number): string {
    const d = new Date(at);
    return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/**
Local date, YYYY-MM-DD.
*/
export function day(at: number): string {
    const d = new Date(at);
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function dateTime(at: number): string {
    return `${day(at)} ${formatClockTime(at).slice(0, 5)}`;
}

export function duration(ms: number): string {
    const minutes = Math.max(0, Math.round(ms / 60_000));
    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${two(minutes % 60)} min`;
}

/**
Short name of a pad: its Rustpad id (the hash), else host and path.
*/
export function padName(padUrl: string): string {
    try {
        const u = new URL(padUrl);
        const id = u.hash.replace(/^#/u, '');
        return id === '' ? `${u.host}${u.pathname === '/' ? '' : u.pathname}` : id;
    } catch {
        return padUrl;
    }
}

/**
"3.5 / 5": the score out of the top of its own range (or the bare score for pre-v0.6.0 reviews lacking a scale).
*/
export function formatScore(score: number, scale: ScoreScale | undefined): string {
    return scale === undefined ? String(score) : `${score} / ${scale.max}`;
}
