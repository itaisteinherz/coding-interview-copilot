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
import type {Pack} from '../src/shared/pack.js';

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
    status: 'ready', snapshot: null, review, error: null, stale: false, problem: '', progress: null, totalUsage: null, timeline: [], changes: null, asked: [], padUrl: null, pack: null,
    clockStartedAt: null,
};

const KEY = 'cic.panel.tab';
const noop = () => {};
const actions = {
    analyze: noop, openOptions: noop, openHistory: noop, setProblem: noop, ask: noop, setPack: vi.fn(),
};
const pack: Pack = {
    id: 'p1',
    title: 'Top-k frequent elements',
    problem: 'Return the k most frequent.',
    reference: 'heap',
    pitfalls: ['Sorting everything'],
    hints: ['Count first', 'Then <b>keep</b> only k'],
    scoring: {5: 'Heap'},
    questions: ['What if nums is a stream?', 'How would you test it?'],
};
const other: Pack = {...pack, id: 'p2', title: 'Two sum'};

function mount(state: PanelState, packs: Pack[] = []) {
    const result = render(<Panel state={state} settings={null} packs={packs} jump={{onReveal: noop}} actions={actions} tabKey={KEY}/>);
    const $ = (selector: string) => result.container.querySelector<HTMLElement>(selector)!;
    return {...result, $};
}

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    actions.setPack.mockClear();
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
        const {$} = mount(store.state(1, []));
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
        rerender(<Panel state={running} settings={null} packs={[]} jump={{onReveal: noop}} actions={actions} tabKey={KEY}/>);
        expect($('#live').textContent).toBe('');
        expect($('#live').getAttribute('aria-live')).toBe('polite');
    });

    describe('question pack', () => {
        it('the Setup select lists None and the pack titles, shows the tab\'s pack and posts the choice', () => {
            localStorage.setItem(KEY, 'setup');
            const {$} = mount({...ready, pack}, [pack, other]);
            const select = $('#pack') as HTMLSelectElement;
            expect(select.labels?.[0]?.textContent).toMatch(/^Question pack/u);
            expect([...select.options].map(o => o.textContent)).toEqual(['None', 'Top-k frequent elements', 'Two sum']);
            expect(select.value).toBe('p1');
            // Above the problem field.
            expect(select.compareDocumentPosition($('#problem'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
            select.value = 'p2';
            fireEvent.change(select);
            expect(actions.setPack).toHaveBeenLastCalledWith('p2');
            select.value = '';
            fireEvent.change(select);
            expect(actions.setPack).toHaveBeenLastCalledWith(null);
        });

        it('the Setup select groups a file\'s problems under its name and selects one inside a group', () => {
            localStorage.setItem(KEY, 'setup');
            const a1 = {
                ...pack, id: 'a1', title: 'Rotate', source: 'Arrays',
            };
            const a2 = {
                ...pack, id: 'a2', title: 'Merge', source: 'Arrays',
            };
            const {$} = mount({...ready, pack: a2}, [pack, a1, a2]);
            const select = $('#pack') as HTMLSelectElement;
            const group = select.querySelector('optgroup')!;
            expect(group.label).toBe('Arrays');
            expect([...group.querySelectorAll('option')].map(o => o.textContent)).toEqual(['Rotate', 'Merge']);
            expect([...select.options].map(o => o.textContent)).toEqual(['None', 'Top-k frequent elements', 'Rotate', 'Merge']);
            expect(select.value).toBe('a2');
            select.value = 'a1';
            fireEvent.change(select);
            expect(actions.setPack).toHaveBeenLastCalledWith('a1');
        });

        it('the Ask tab shows the pack\'s hints, collapsed, and its questions, as text', () => {
            localStorage.setItem(KEY, 'ask');
            const {$} = mount({...ready, pack});
            const section = $('#panel-ask .pack');
            expect(section.querySelector('h2')!.textContent).toBe('From the question pack Top-k frequent elements');
            const hints = [...section.querySelectorAll('details')];
            expect(hints.map(d => d.querySelector('summary')!.textContent)).toEqual(['Hint 1', 'Hint 2']);
            expect(hints.every(d => !d.open)).toBe(true);
            expect(hints[1].textContent).toBe('Hint 2Then <b>keep</b> only k');
            expect(section.querySelector('b')).toBeNull();
            expect([...section.querySelectorAll(':scope .pack-questions li')].map(li => li.textContent)).toEqual(['What if nums is a stream?', 'How would you test it?']);
            // The questions have their own caption, so they don't read as part of the last hint.
            const list = $('#panel-ask .pack-questions');
            expect(document.querySelector(`#${list.getAttribute('aria-labelledby')!}`)!.textContent).toBe('Questions');
            // The review's own questions are still there.
            expect($('#panel-ask .qlist').textContent).toContain('Why a heap?');
        });

        it('a newly chosen pack\'s hints start collapsed', () => {
            localStorage.setItem(KEY, 'ask');
            const {container, rerender} = mount({...ready, pack});
            const opened = container.querySelector<HTMLDetailsElement>(':scope #panel-ask details')!;
            opened.open = true;
            rerender(<Panel state={{...ready, pack: other}} settings={null} packs={[pack, other]} jump={{onReveal: noop}} actions={actions} tabKey={KEY}/>);
            const hints = [...container.querySelectorAll<HTMLDetailsElement>(':scope #panel-ask details')];
            expect(hints).toHaveLength(2);
            expect(hints.some(d => d.open)).toBe(false);
        });

        it('the Ask tab shows the pack before the first review too, and nothing without a pack', () => {
            localStorage.setItem(KEY, 'ask');
            const {$, rerender} = mount({...ready, review: null, pack});
            expect($('#panel-ask .pack')).not.toBeNull();
            expect($('#panel-ask').textContent).toContain('Questions to ask the candidate appear here after the first review.');
            rerender(<Panel state={ready} settings={null} packs={[pack]} jump={{onReveal: noop}} actions={actions} tabKey={KEY}/>);
            expect($('#panel-ask .pack')).toBeNull();
            expect($('#panel-ask').textContent).not.toContain('From the question pack');
        });
    });
});
