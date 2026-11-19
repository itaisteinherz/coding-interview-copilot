import type {HighlightItem, Review} from './types.js';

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
