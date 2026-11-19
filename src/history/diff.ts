import {matchLines} from '../shared/line-map.js';

export type DiffLine = {op: 'same' | 'add' | 'del'; text: string; oldNo: number | null; newNo: number | null};

const linesOf = (s: string) => (s === '' ? [] : s.split('\n'));

/**
Full line diff of two code versions (LCS from line-map), every line of both in order.
*/
export function lineDiff(before: string, after: string): DiffLine[] {
    const a = linesOf(before);
    const b = linesOf(after);
    const map = matchLines(a, b);
    const out: DiffLine[] = [];
    let j = 0;
    for (const [i, text] of a.entries()) {
        const to = map[i];
        if (to === -1) {
            out.push({
                op: 'del', text, oldNo: i + 1, newNo: null,
            });
            continue;
        }

        while (j < to) {
            out.push({
                op: 'add', text: b[j], oldNo: null, newNo: j + 1,
            });
            j++;
        }

        out.push({
            op: 'same', text, oldNo: i + 1, newNo: j + 1,
        });
        j++;
    }

    for (; j < b.length; j++) {
        out.push({
            op: 'add', text: b[j], oldNo: null, newNo: j + 1,
        });
    }

    return out;
}

export function diffStats(lines: DiffLine[]): {added: number; removed: number} {
    return {added: lines.filter(l => l.op === 'add').length, removed: lines.filter(l => l.op === 'del').length};
}

/**
Unified diff (`@@ -a,b +c,d @@` hunks with `context` unchanged lines around each change); '' when equal.
*/
export function unifiedDiff(before: string, after: string, context = 3): string {
    const lines = lineDiff(before, after);
    const changed = lines.map((l, i) => (l.op === 'same' ? -1 : i)).filter(i => i !== -1);
    if (changed.length === 0) {
        return '';
    }

    const hunks: Array<[number, number]> = [];
    for (const i of changed) {
        const from = Math.max(0, i - context);
        const to = Math.min(lines.length - 1, i + context);
        const last = hunks.at(-1);
        if (last && from <= last[1] + 1) {
            last[1] = to;
        } else {
            hunks.push([from, to]);
        }
    }

    const out: string[] = [];
    for (const [from, to] of hunks) {
        const part = lines.slice(from, to + 1);
        const olds = part.filter(l => l.op !== 'add');
        const news = part.filter(l => l.op !== 'del');
        const start = (side: DiffLine[], key: 'oldNo' | 'newNo', fallback: number) => side[0]?.[key] ?? fallback;
        // An empty side starts at the line before the hunk (unified-diff convention).
        const oldStart = start(olds, 'oldNo', lines.slice(0, from).filter(l => l.op !== 'add').length);
        const newStart = start(news, 'newNo', lines.slice(0, from).filter(l => l.op !== 'del').length);
        out.push(`@@ -${oldStart},${olds.length} +${newStart},${news.length} @@`);
        for (const l of part) {
            out.push(`${l.op === 'add' ? '+' : (l.op === 'del' ? '-' : ' ')}${l.text}`);
        }
    }

    return out.join('\n');
}
