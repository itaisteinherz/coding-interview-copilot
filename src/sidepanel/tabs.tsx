import {kindOf} from '../shared/highlights.js';
import type {PanelState} from '../shared/types.js';
import {capitalize, plural} from './ui.js';
import {WORST_FIRST} from './view.js';

export const TAB_NAMES = ['review', 'ask', 'setup'] as const;
export type TabName = typeof TAB_NAMES[number];

/**
A tab's badge (`title` is its tooltip) and the tab's own accessible `label`; the badge itself is aria-hidden.
*/
type Badge = {text: string; cls: string; title: string; label: string};

/**
Review: the issue count coloured by the worst kind, or a red "!" when the last review failed. Ask: the questions
not asked yet. Setup: a dot, filled once a problem statement is set.
*/
function badgesOf(state: PanelState): Record<TabName, Badge> {
    const {review} = state;
    let reviewBadge: Badge = {
        text: '', cls: '', title: '', label: 'Review',
    };
    if (state.error) {
        reviewBadge = {
            text: '!', cls: 'sev-error', title: 'The last review failed', label: 'Review, last review failed',
        };
    } else if (review) {
        const n = review.issues.length;
        const worst = WORST_FIRST.find(k => review.issues.some(i => kindOf(i) === k));
        reviewBadge = {
            text: String(n),
            cls: worst === undefined ? 'ok' : `sev-${worst}`,
            title: worst === undefined ? 'No issues' : `${plural(n, 'issue')}; worst: ${worst}`,
            label: `Review, ${plural(n, 'issue')}`,
        };
    }

    const left = review?.questions.filter(q => !state.asked.includes(q.question)).length;
    const askBadge: Badge = left === undefined
        ? {
            text: '–', cls: 'mute', title: 'No questions yet', label: 'Ask',
        }
        : {
            text: String(left), cls: left > 0 ? 'acc' : 'mute', title: 'Questions not asked yet', label: `Ask, ${plural(left, 'question')} left`,
        };

    const hasProblem = state.problem.trim() !== '';
    const setupBadge: Badge = hasProblem
        ? {
            text: '', cls: 'dotb', title: 'Problem statement set', label: 'Setup, problem statement set',
        }
        : {
            text: '', cls: 'dotb off', title: 'No problem statement', label: 'Setup',
        };

    return {review: reviewBadge, ask: askBadge, setup: setupBadge};
}

type TabListProps = {
    selected: TabName;
    onSelect(tab: TabName): void;
    state: PanelState;
};

/**
ARIA tabs (each names its panel, #panel-<name>, in aria-controls): click or arrow keys (Left/Right wrap, Home/End)
select and focus; only the selected tab is in the tab order. It never switches tabs on its own.
*/
export function TabList({selected, onSelect, state}: TabListProps) {
    const badges = badgesOf(state);
    function onKeyDown(event: KeyboardEvent) {
        const index = TAB_NAMES.indexOf(selected);
        const moves = new Map<string, number>([
            ['ArrowRight', (index + 1) % TAB_NAMES.length], ['ArrowLeft', (index - 1 + TAB_NAMES.length) % TAB_NAMES.length], ['Home', 0], ['End', TAB_NAMES.length - 1],
        ]);
        const next = moves.get(event.key);
        if (next === undefined) {
            return;
        }

        event.preventDefault();
        onSelect(TAB_NAMES[next]);
        (event.currentTarget as HTMLElement).querySelector<HTMLElement>(`#tab-${TAB_NAMES[next]}`)?.focus();
    }

    return (
        <div id='tabs' aria-label='Panel sections' role='tablist' onKeyDown={onKeyDown}>
            {TAB_NAMES.map(name => {
                const isSelected = name === selected;
                const badge = badges[name];
                return (
                    <button
                        key={name}
                        id={`tab-${name}`}
                        type='button'
                        role='tab'
                        aria-controls={`panel-${name}`}
                        aria-selected={isSelected ? 'true' : 'false'}
                        aria-label={badge.label}
                        tabIndex={isSelected ? 0 : -1}
                        data-tab={name}
                        onClick={() => {
                            onSelect(name);
                        }}
                    >
                        {capitalize(name)}
                        <span id={`badge-${name}`} class={`badge ${badge.cls}`.trim()} title={badge.title} aria-hidden='true'>{badge.text}</span>
                    </button>
                );
            })}
        </div>
    );
}
