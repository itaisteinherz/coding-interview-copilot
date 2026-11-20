import type {
    Issue,
    PanelState,
    Severity,
    TimelineEntry,
} from '../shared/types.js';
import type {ReviewError} from '../review/client.js';

/**
Derived facts the header, tabs and tab panels share.
*/
export type Kind = Severity | 'integrity';
export const kindOf = (i: Pick<Issue, 'category' | 'severity'>): Kind => (i.category === 'integrity' ? 'integrity' : i.severity);
// Badge colour: the worst kind present. Integrity ranks above info: it is the one thing an interviewer must not miss.
export const WORST_FIRST: Kind[] = ['error', 'warning', 'integrity', 'info'];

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

export const ERROR_TEXT: Record<ReviewError['kind'], [headline: string, action?: 'options' | 'retry']> = {
    'no-key': ['No API key set', 'options'],
    auth: ['API key rejected', 'options'],
    'bad-model': ['Model settings not accepted', 'options'],
    'rate-limit': ['Provider rate limit reached', 'retry'],
    network: ['Couldn\'t reach the provider', 'retry'],
    incomplete: ['The review was cut off', 'retry'],
    'bad-output': ['The model returned an unusable review', 'retry'],
    refusal: ['The model declined to review'],
    'too-large': ['Code too long to review'],
};

export const errorHeadline = (error: ReviewError) => (ERROR_TEXT[error.kind] ?? ['Review failed'])[0];

/**
Scores are whole or half points: "▲1", "▼0.5", "="; `word` says it before the earlier score ("Up from 3").
*/
export function deltaText(from: number, to: number): {text: string; dir: 'up' | 'down' | 'flat'; word: string} {
    const d = to - from;
    if (d === 0) {
        return {text: '=', dir: 'flat', word: 'Same as'};
    }

    return d > 0 ? {text: `▲${d}`, dir: 'up', word: 'Up from'} : {text: `▼${-d}`, dir: 'down', word: 'Down from'};
}
