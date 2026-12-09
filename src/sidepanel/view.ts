import type {PanelState, TimelineEntry} from '../shared/types.js';
import {isSameScale} from '../shared/score.js';
import type {IssueKind} from '../shared/highlights.js';

/**
Derived facts the header, tabs and tab panels share.
*/
// Badge colour: the worst kind present. Integrity ranks above info: it is the one thing an interviewer must not miss.
export const WORST_FIRST: IssueKind[] = ['error', 'warning', 'integrity', 'info'];

/**
The timeline entry of the review shown; undefined when the review predates the timeline or there is none.
*/
export function currentEntry(state: PanelState): TimelineEntry | undefined {
    const last = state.timeline.at(-1);
    return state.review && last?.reviewedAt === state.review.reviewedAt ? last : undefined;
}

/**
The shown review's number in this tab (#5); 0 without a review.
*/
export function reviewNumber(state: PanelState): number {
    return state.review ? (currentEntry(state)?.seq ?? ((state.timeline.at(-1)?.seq ?? 0) + 1)) : 0;
}

/**
Earlier reviews in this tab, oldest first (the shown review excluded).
*/
export function earlierEntries(state: PanelState): TimelineEntry[] {
    return currentEntry(state) ? state.timeline.slice(0, -1) : state.timeline;
}

/**
The review before the shown one, to compare scores with; undefined for a first review or when the range changed in between.
*/
export function previousEntry(state: PanelState): TimelineEntry | undefined {
    const previous = earlierEntries(state).at(-1);
    return previous && state.review && isSameScale(previous.scale, state.review.scale) ? previous : undefined;
}

/**
This tab's scores on the shown review's range, oldest first, the shown review last.
*/
export function scoresOnScale(state: PanelState): number[] {
    if (!state.review) {
        return [];
    }

    const {scale} = state.review;
    const scores = state.timeline.filter(entry => isSameScale(entry.scale, scale)).map(entry => entry.score);
    if (!currentEntry(state)) {
        scores.push(state.review.score); // A review persisted before the timeline existed
    }

    return scores;
}
