import type {PanelState} from '../shared/types.js';
import {plural} from './dom.js';
import {kindOf, WORST_FIRST} from './view.js';

export const TAB_NAMES = ['review', 'ask', 'setup'] as const;
export type TabName = typeof TAB_NAMES[number];

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const isTabName = (v: unknown): v is TabName => typeof v === 'string' && (TAB_NAMES as readonly string[]).includes(v);

/**
ARIA tabs over `list`'s [role=tab] buttons (each names its panel in aria-controls): click or arrow keys
(Left/Right wrap, Home/End) select, one tab is in the tab order. The choice is remembered in `storage`
under `key`; storage may be missing or throw (private mode, blocked site data), which only loses the memory.
Nothing here ever switches tabs on its own.
*/
export function initTabs(list: HTMLElement, {storage, key, onSelect}: {storage?: StorageLike; key: string; onSelect?: (tab: TabName) => void}) {
    const tabs = [...list.querySelectorAll<HTMLElement>('[role=tab]')];
    const nameOf = (tab: HTMLElement): TabName => (isTabName(tab.dataset.tab) ? tab.dataset.tab : 'review');
    const panelOf = (tab: HTMLElement) => {
        const id = tab.getAttribute('aria-controls');
        return id === null ? null : list.ownerDocument.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    };

    let selected: TabName = 'review';

    function select(name: TabName, {focus = false, remember = true} = {}): void {
        selected = name;
        for (const tab of tabs) {
            const isSelected = nameOf(tab) === name;
            tab.setAttribute('aria-selected', String(isSelected));
            tab.tabIndex = isSelected ? 0 : -1;
            const panel = panelOf(tab);
            if (panel) {
                panel.hidden = !isSelected;
            }

            if (isSelected && focus) {
                tab.focus();
            }
        }

        if (remember) {
            try {
                storage?.setItem(key, name);
            } catch {
                // Not remembered; the selection itself still works
            }
        }

        onSelect?.(name);
    }

    for (const tab of tabs) {
        tab.addEventListener('click', () => {
            select(nameOf(tab));
        });
    }

    list.addEventListener('keydown', event => {
        const index = tabs.findIndex(t => nameOf(t) === selected);
        const moves = new Map<string, number>([
            ['ArrowRight', (index + 1) % tabs.length], ['ArrowLeft', (index - 1 + tabs.length) % tabs.length], ['Home', 0], ['End', tabs.length - 1],
        ]);
        const next = moves.get(event.key);
        if (next === undefined) {
            return;
        }

        event.preventDefault();
        select(nameOf(tabs[next]), {focus: true});
    });

    let saved: string | null = null;
    try {
        saved = storage?.getItem(key) ?? null;
    } catch {
        // Fall back to the Review tab
    }

    select(isTabName(saved) ? saved : 'review', {remember: false});
    return {
        select,
        get selected() {
            return selected;
        },
    };
}

export type Badges = {review: HTMLElement; ask: HTMLElement; setup: HTMLElement};

const tabOf = (badge: HTMLElement) => badge.closest<HTMLElement>('[role=tab]');

function setBadge(badge: HTMLElement, cls: string, text: string, label: string): void {
    badge.className = `badge ${cls}`.trim();
    badge.textContent = text;
    badge.title = label;
    badge.setAttribute('aria-hidden', 'true'); // The tab's own label carries the words
}

/**
Review: the issue count coloured by the worst kind, or a red "!" when the last review failed. Ask: the questions
not asked yet. Setup: a dot, filled once a problem statement is set.
*/
export function renderBadges(b: Badges, state: PanelState): void {
    const {review} = state;
    let reviewLabel = 'Review';
    if (state.error) {
        setBadge(b.review, 'err', '!', 'The last review failed');
        reviewLabel = 'Review, last review failed';
    } else if (review) {
        const n = review.issues.length;
        const worst = WORST_FIRST.find(k => review.issues.some(i => kindOf(i) === k));
        const label = worst === undefined ? 'No issues' : `${plural(n, 'issue')}; worst: ${worst}`;
        setBadge(b.review, worst === undefined ? 'ok' : `sev-${worst}`, String(n), label);
        reviewLabel = `Review, ${plural(n, 'issue')}`;
    } else {
        setBadge(b.review, '', '', '');
    }

    let askLabel = 'Ask';
    if (review) {
        const left = review.questions.filter(q => !state.asked.includes(q.question)).length;
        setBadge(b.ask, left > 0 ? 'acc' : 'mute', String(left), 'Questions not asked yet');
        askLabel = `Ask, ${plural(left, 'question')} left`;
    } else {
        setBadge(b.ask, 'mute', '–', 'No questions yet');
    }

    const hasProblem = state.problem.trim() !== '';
    setBadge(b.setup, hasProblem ? 'dotb' : 'dotb off', '', hasProblem ? 'Problem statement set' : 'No problem statement');
    const labels: Array<[HTMLElement, string]> = [[b.review, reviewLabel], [b.ask, askLabel], [b.setup, hasProblem ? 'Setup, problem statement set' : 'Setup']];
    for (const [badge, label] of labels) {
        tabOf(badge)?.setAttribute('aria-label', label);
    }
}
