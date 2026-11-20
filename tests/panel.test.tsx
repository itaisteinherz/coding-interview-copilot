import {cleanup, fireEvent, render} from '@testing-library/preact';
import {
    afterEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {TabStore, type PersistedTab} from '../src/background/store.js';
import {Panel} from '../src/sidepanel/panel.js';
import {announcement} from '../src/sidepanel/review.js';
import type {PanelState, Review} from '../src/shared/types.js';

const review: Review = {
    score: 4,
    summary: {
        overall: 'o', strengths: 's', weaknesses: 'w', complexity: 'c',
    },
    issues: [{
        line: 2, endLine: null, severity: 'warning', category: 'bug', message: 'off by one',
    }],
    questions: [{question: 'Why a heap?', why: '', lines: []}],
    reviewedCode: 'a\nb',
    reviewedVersionId: 1,
    reviewedAt: Date.UTC(2026, 10, 20, 14, 31),
    servedBy: 'm',
};
const ready: PanelState = {
    status: 'ready', snapshot: null, review, error: null, stale: false, problem: '', progress: null, totalUsage: null, timeline: [], changes: null, asked: [], padUrl: null,
};

const KEY = 'cic.panel.tab';
const noop = () => {};
const actions = {
    analyze: noop, openOptions: noop, openHistory: noop, setProblem: noop, ask: noop,
};

function mount(state: PanelState) {
    const result = render(<Panel state={state} settings={null} jump={{onReveal: noop}} actions={actions} tabKey={KEY}/>);
    const $ = (selector: string) => result.container.querySelector<HTMLElement>(selector)!;
    return {...result, $};
}

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    localStorage.clear();
});

describe('Panel', () => {
    it('renders a record persisted before the timeline, changes, ticks and pad URL existed', () => {
        const {summary: _, reviewedCode: __, ...oldReview} = review;
        // As chrome.storage hands it back, typed by what newer versions write.
        const old = structuredClone<unknown>({
            snapshot: null, noEditor: false, review: {...oldReview, scoreRationale: 'Old `free` text.'}, error: null,
        }) as PersistedTab;
        const store = new TabStore();
        store.hydrate(1, old);
        const {$} = mount(store.state(1));
        expect($('#panel-review .rev p.rationale').textContent).toBe('Old free text.');
        expect($('#panel-review dl.points')).toBeNull();
        expect($('#score').dataset.score).toBe('4');
    });

    it('shows Review, Ask or Setup and keeps one tab panel visible', () => {
        const {$} = mount(ready);
        expect($('#panel-review').hidden).toBe(false);
        expect($('#panel-ask').hidden).toBe(true);
        expect($('#panel-setup').hidden).toBe(true);
        fireEvent.click($('#tab-setup'));
        expect($('#panel-review').hidden).toBe(true);
        expect($('#panel-setup').hidden).toBe(false);
        expect($('#tab-setup').getAttribute('aria-selected')).toBe('true');
    });

    it('restores the selected tab from storage and remembers the next one', () => {
        localStorage.setItem(KEY, 'ask');
        const {$} = mount(ready);
        expect($('#panel-ask').hidden).toBe(false);
        expect($('#tab-ask').getAttribute('aria-selected')).toBe('true');
        fireEvent.click($('#tab-setup'));
        expect(localStorage.getItem(KEY)).toBe('setup');
    });

    it('falls back to Review when storage throws, and still switches tabs', () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new Error('blocked');
        });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new Error('blocked');
        });
        const {$} = mount(ready);
        expect($('#panel-review').hidden).toBe(false);
        fireEvent.click($('#tab-ask'));
        expect($('#panel-ask').hidden).toBe(false);
    });

    it('the question count opens the Ask tab and focuses it', () => {
        const {$, container} = mount(ready);
        const questions = [...container.querySelectorAll<HTMLElement>(':scope .counts .jump')].find(b => b.textContent === '1 question')!;
        fireEvent.click(questions);
        expect($('#panel-ask').hidden).toBe(false);
        expect(document.activeElement).toBe($('#tab-ask'));
    });

    it('announces in the live region exactly what announcement(state) says', () => {
        const {$, rerender} = mount(ready);
        expect($('#live').textContent).toBe(announcement(ready));
        expect($('#live').textContent).not.toBe('');
        const running = {...ready, status: 'analyzing' as const};
        rerender(<Panel state={running} settings={null} jump={{onReveal: noop}} actions={actions} tabKey={KEY}/>);
        expect($('#live').textContent).toBe('');
        expect($('#live').getAttribute('aria-live')).toBe('polite');
    });
});
