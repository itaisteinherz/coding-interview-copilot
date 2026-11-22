import type {
    HighlightItem,
    Issue,
    IssueCategory,
    Review,
    Severity,
} from './types.js';

/**
An issue's first and last line, or null for a general issue.
*/
export const issueRange = (i: Pick<Issue, 'line' | 'endLine'>): [number, number] | null =>
    (i.line === null ? null : [i.line, Math.max(i.endLine ?? i.line, i.line)]);

/**
Editor-highlight items for a review's issues; issues without a line are skipped.
*/
export function issueItems(review: Review): HighlightItem[] {
    const items: HighlightItem[] = [];
    for (const i of review.issues) {
        const range = issueRange(i);
        if (range) {
            items.push({
                start: range[0], end: range[1], severity: i.severity, category: i.category, message: i.message,
            });
        }
    }

    return items;
}

/**
How an issue is shown: its severity, or integrity, which outranks severity.
*/
export type IssueKind = Severity | 'integrity';
export const kindOf = (i: {category: IssueCategory; severity: Severity}): IssueKind => (i.category === 'integrity' ? 'integrity' : i.severity);

export const maxHighlightItems = 100;
export const maxHighlightMessage = 500;

const severities = new Set<unknown>(['error', 'warning', 'info'] satisfies Severity[]);
const categories = new Set<unknown>(['syntax', 'bug', 'smell', 'complexity', 'style', 'integrity'] satisfies IssueCategory[]);

/**
A 1-based line number: a safe integer >= 1.
*/
export const isLineNumber = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 1;

/**
`start` and `end` are line numbers that form a range (`end` not before `start`).
*/
export const isLineRange = <T extends {start?: unknown; end?: unknown}>(r: T): r is T & {start: number; end: number} =>
    isLineNumber(r.start) && isLineNumber(r.end) && r.end >= r.start;

function toItem(x: unknown): HighlightItem | null {
    if (typeof x !== 'object' || x === null) {
        return null;
    }

    const r = x as Record<string, unknown>;
    const {severity, category, message} = r;
    if (typeof message !== 'string' || !isLineRange(r) || !severities.has(severity) || !categories.has(category)) {
        return null;
    }

    return {
        start: r.start, end: r.end, severity: severity as Severity, category: category as IssueCategory, message: message.slice(0, maxHighlightMessage),
    };
}

/**
Validates untrusted highlight items (e.g. from a page message): null when `x` is not an array;
otherwise the first 100 valid items, as fresh objects, with messages cut to 500 chars.
*/
export function sanitizeHighlightItems(x: unknown): HighlightItem[] | null {
    if (!Array.isArray(x)) {
        return null;
    }

    const items: HighlightItem[] = [];
    for (const v of x as unknown[]) {
        const item = toItem(v);
        if (!item) {
            continue;
        }

        items.push(item);
        if (items.length === maxHighlightItems) {
            break;
        }
    }

    return items;
}
