import type {
    HighlightItem,
    IssueCategory,
    Review,
    Severity,
} from './types.js';

/**
Editor-highlight items for a review's issues; issues without a line are skipped.
*/
export function issueItems(review: Review): HighlightItem[] {
    const items: HighlightItem[] = [];
    for (const i of review.issues) {
        if (i.line === null) {
            continue;
        }

        const end = i.endLine ?? i.line;
        items.push({
            start: i.line, end: Math.max(end, i.line), severity: i.severity, category: i.category, message: i.message,
        });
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

function toItem(x: unknown): HighlightItem | null {
    if (typeof x !== 'object' || x === null) {
        return null;
    }

    const {
        start, end, severity, category, message,
    } = x as Record<string, unknown>;
    if (typeof message !== 'string' || !isLineNumber(start) || !isLineNumber(end) || end < start || !severities.has(severity) || !categories.has(category)) {
        return null;
    }

    return {
        start, end, severity: severity as Severity, category: category as IssueCategory, message: message.slice(0, maxHighlightMessage),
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
