import {
    act,
    cleanup,
    fireEvent,
    render,
} from '@testing-library/preact';
import type {VNode} from 'preact';
import {
    afterEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {AskTab} from '../src/sidepanel/ask.js';
import {Header, Sparkline, statusOf} from '../src/sidepanel/header.js';
import {SetupTab, type PanelSettings} from '../src/sidepanel/setup.js';
import {TabList, type TabName} from '../src/sidepanel/tabs.js';
import type {Jump} from '../src/sidepanel/ui.js';
import type {PanelState, Review, TimelineEntry} from '../src/shared/types.js';
import type {Pack} from '../src/shared/pack.js';
import {DEFAULT_SCALE, type ScoreScale} from '../src/shared/score.js';

const review: Review = {
    score: 5,
    scale: {min: 1, max: 6},
    summary: {
        overall: 'o', strengths: 's', weaknesses: 'w', complexity: 'c',
    },
    issues: [
        {
            line: 3, endLine: null, severity: 'info', category: 'style', message: 'naming',
        },
        {
            line: 9, endLine: 15, severity: 'info', category: 'integrity', message: 'pasted',
        },
    ],
    questions: [
        {question: 'Why a heap?', why: 'Checks `O(n log k)`', lines: [12, 4, 12]},
        {question: 'What about ties?', why: '', lines: []},
        {question: 'Can you do it in O(n)?', why: 'Stretch', lines: [15]},
    ],
    reviewedCode: 'a\nb\nc',
    reviewedVersionId: 3,
    reviewedAt: Date.UTC(2026, 10, 20, 14, 31),
    servedBy: 'deepseek-ai/DeepSeek-V4.1-Flash',
    usage: {
        input: 917, cached: 640, output: 1104, reasoning: 397,
    },
};
const base: PanelState = {
    status: 'ready', snapshot: null, review: null, error: null, stale: false, problem: '', progress: null, totalUsage: null, timeline: [], changes: null, asked: [], padUrl: null, pack: null,
    clockStartedAt: null,
};
const mk = (p: Partial<PanelState> = {}): PanelState => ({...base, ...p});
const entry = (seq: number, score: number, reviewedAt: number, durationMs?: number, scale?: ScoreScale): TimelineEntry => ({ // eslint-disable-line max-params -- a terse fixture builder
    seq, reviewedAt, score, band: score <= 2 ? 'weak' : 'solid', durationMs, change: 'c', scale: scale ?? {min: 1, max: 6},
});
const progress = (phase: 'sending' | 'thinking' | 'writing', reached: Array<'sending' | 'started' | 'thinking' | 'writing'>, startedAt = 1000) => ({
    phase, reached, phaseStartedAt: startedAt, startedAt,
});
const twoReviews = () => mk({
    review,
    timeline: [entry(1, 2, review.reviewedAt - 600_000), entry(2, 4, review.reviewedAt - 120_000), entry(3, 5, review.reviewedAt, 8000)],
    totalUsage: {
        input: 5100, cached: 900, output: 7800, reasoning: 2000,
    },
    changes: {issues: ['same', 'new'], fixed: [], newQuestions: [false, false, true]},
});

const noop = () => {};

/**
Renders `view(state)`; `rerenderWith` is a state push.
*/
function mount(view: (state: PanelState) => VNode, state: PanelState) {
    const result = render(view(state));
    return {
        root: result.container as HTMLElement,
        $: (selector: string) => result.container.querySelector<HTMLElement>(selector)!,
        rerenderWith(next: PanelState) {
            result.rerender(view(next));
        },
    };
}

const mountHeader = (state: PanelState, now?: () => number, scale?: ScoreScale) => mount(
    s => <Header state={s} scale={scale} onAnalyze={noop} onOpenHistory={noop} onOpenOptions={noop} now={now}/>,
    state,
);
const spark = (state: PanelState) => render(<Sparkline state={state}/>).container.querySelector('svg')!;

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('header', () => {
    it('score badge: "– /5" before any review, "5 /6" for a first one saved without a scale, "4 → 5 ▲1" once an earlier one exists', () => {
        const h = mountHeader(mk());
        expect(h.$('#score').textContent).toBe('– /5');
        expect(h.$('#score').className).toBe('score none');
        expect(h.$('#score').dataset.score).toBeUndefined();
        h.rerenderWith(mk({review, timeline: [entry(1, 5, review.reviewedAt)]}));
        expect(h.$('#score').textContent).toBe('5 /6');
        expect(h.$('#score').className).toBe('score strong');
        expect(h.$('#score').dataset.score).toBe('5');
        h.rerenderWith(twoReviews());
        expect(h.$('#score').textContent).toBe('4→5▲1');
        expect(h.$('#score .delta').className).toBe('delta up');
        expect(h.$('#scoreLink').title).toBe('#3 scored 5/6 Strong, up from 4. Scores in this tab: 2, 4, 5. Open this session in History');
    });

    it('score badge out of the review\'s own scale: "4 /5" on the default, "73 /100", and "– /max" of the configured range before any', () => {
        const scaled = {...review, score: 4, scale: DEFAULT_SCALE};
        const h = mountHeader(mk({review: scaled, timeline: [entry(1, 4, review.reviewedAt, undefined, DEFAULT_SCALE)]}));
        expect(h.$('#score').textContent).toBe('4 /5');
        expect(h.$('#score').className).toBe('score strong');
        expect(h.$('#scoreLink').title).toMatch(/^#1 scored 4\/5 Strong\./u);
        h.rerenderWith(mk({review: {...review, score: 73, scale: {min: 0, max: 100}}}));
        expect(h.$('#score').textContent).toBe('73 /100');
        expect(h.$('#score').className).toBe('score strong');
        expect(mountHeader(mk(), undefined, {min: 0, max: 100}).$('#score').textContent).toBe('– /100');
    });

    it('shows no delta across a scale change, and the sparkline only has reviews on the shown review\'s scale', () => {
        const scaled = {...review, score: 4, scale: DEFAULT_SCALE};
        const state = mk({
            review: scaled,
            timeline: [entry(1, 5, 1), entry(2, 3, 2, undefined, DEFAULT_SCALE), entry(3, 4, review.reviewedAt, undefined, DEFAULT_SCALE)],
        });
        const h = mountHeader(state);
        expect(h.$('#score').textContent).toBe('3→4▲1');
        expect(h.$('#scoreLink').title).toBe('#3 scored 4/5 Strong, up from 3. Scores in this tab: 3, 4. Open this session in History');
        expect(spark(state).querySelector('polyline')!.getAttribute('points')!.split(' ')).toHaveLength(2);
        const changed = mk({review: scaled, timeline: [entry(1, 5, 1), entry(2, 4, review.reviewedAt, undefined, DEFAULT_SCALE)]});
        h.rerenderWith(changed);
        expect(h.$('#score').textContent).toBe('4 /5');
        expect(h.$('#score .delta')).toBeNull();
        expect(h.$('#scoreLink').title).toBe('#2 scored 4/5 Strong. Scores in this tab: 4. Open this session in History');
        expect(spark(changed).querySelector('polyline')).toBeNull();
    });

    it('a drop reads ▼ with the half point, no change reads =', () => {
        const h = mountHeader(mk({review: {...review, score: 3.5}, timeline: [entry(1, 4, 1), entry(2, 3.5, review.reviewedAt)]}));
        expect(h.$('#score .delta').textContent).toBe('▼0.5');
        h.rerenderWith(mk({review: {...review, score: 4}, timeline: [entry(1, 4, 1), entry(2, 4, review.reviewedAt)]}));
        expect(h.$('#score .delta').textContent).toBe('=');
    });

    it('sparkline: one point per review, oldest to newest, the newest in its band colour; a hollow pending point while analyzing', () => {
        const done = spark(twoReviews());
        const points = done.querySelector('polyline')!.getAttribute('points')!.split(' ').map(p => p.split(',').map(Number));
        expect(points).toHaveLength(3);
        expect(points[0][0]).toBeLessThan(points[2][0]);
        expect(points[0][1]).toBeGreaterThan(points[2][1]); // Higher score, higher point
        expect(done.querySelector('.spark-last')!.getAttribute('class')).toBe('spark-last strong');
        expect(done.querySelector('.spark-pending')).toBeNull();
        const running = spark({...twoReviews(), status: 'analyzing', progress: progress('sending', ['sending'])});
        expect(running.querySelector('.spark-pending')).not.toBeNull();
        expect(spark(mk()).querySelector('.spark-base')).not.toBeNull();
        expect(spark(mk()).querySelector('circle')).toBeNull();
    });

    it('sparkline with one review: a dashed track leads in to the lone point at its height', () => {
        const one = spark(mk({review, timeline: [entry(1, 5, review.reviewedAt)]}));
        expect(one.querySelector('polyline')).toBeNull();
        const track = one.querySelector('.spark-base')!;
        const dot = one.querySelector('.spark-last')!;
        expect(Number(track.getAttribute('x1'))).toBeLessThan(Number(dot.getAttribute('cx')));
        expect(track.getAttribute('x2')).toBe(dot.getAttribute('cx'));
        expect(track.getAttribute('y1')).toBe(dot.getAttribute('cy'));
        expect(track.getAttribute('y2')).toBe(dot.getAttribute('cy'));
    });

    it('status: one word, or the elapsed seconds while analyzing', () => {
        const words = (p: Partial<PanelState>, now = 0) => statusOf(mk(p), now).word;
        expect(words({status: 'no-pad'})).toBe('No pad');
        expect(words({status: 'no-editor'})).toBe('No editor');
        expect(words({status: 'empty'})).toBe('Empty pad');
        expect(words({})).toBe('Ready');
        expect(words({review})).toBe('Current');
        expect(words({review, stale: true})).toBe('Edited');
        expect(words({status: 'error', error: {kind: 'network', message: 'x'}})).toBe('Failed');
        expect(words({status: 'error', error: {kind: 'no-key', message: 'x'}, review})).toBe('No API key');
        expect(words({status: 'analyzing', progress: progress('thinking', ['sending', 'thinking'])}, 15_200)).toBe('14s');
        expect(statusOf(mk({review, stale: true}), 0).tone).toBe('warn');
        expect(statusOf(mk({review}), 0).tone).toBe('ok');
    });

    it('renders the status with a coloured dot; the ticker counts the seconds while analyzing and stops after', () => {
        vi.useFakeTimers({now: 1000});
        const state = mk({status: 'analyzing', review, progress: progress('thinking', ['sending', 'thinking'])});
        const h = mountHeader(state);
        expect(h.$('#status').className).toBe('status busy');
        expect(h.$('#status .dot').className).toBe('dot busy');
        const word = h.$('#status .word');
        expect(word.textContent).toBe('0s');
        void act(() => {
            vi.advanceTimersByTime(3000);
        });
        expect(h.$('#status .word')).toBe(word);
        expect(word.textContent).toBe('3s');
        expect(h.$('#status').title).toBe('Review #2 running, 3 s elapsed');
        h.rerenderWith(mk({review}));
        expect(vi.getTimerCount()).toBe(0);
        expect(word.textContent).toBe('Current');
    });

    it('Analyze reads "Analyzing" with a spinner and is busy and disabled while a review runs', () => {
        const h = mountHeader(mk({review}));
        const button = () => h.$('#analyze') as HTMLButtonElement;
        expect(button().textContent).toBe('Analyze');
        expect(button().disabled).toBe(false);
        expect(button().getAttribute('aria-busy')).toBe('false');
        h.rerenderWith(mk({status: 'analyzing', progress: progress('sending', ['sending'])}));
        expect(button().textContent).toBe('Analyzing');
        expect(button().querySelector('.spinner')).not.toBeNull();
        expect(button().disabled).toBe(true);
        expect(button().getAttribute('aria-busy')).toBe('true');
        expect(button().title).toBe('A review is running');
        for (const status of ['no-pad', 'no-editor', 'empty'] as const) {
            h.rerenderWith(mk({status}));
            expect(button().disabled).toBe(true);
            expect(button().textContent).toBe('Analyze');
        }
    });

    it('Analyze, the score, History and Options call their handlers', () => {
        const calls: string[] = [];
        const {container} = render(<Header
            state={mk({review})}
            onAnalyze={() => {
                calls.push('analyze');
            }}
            onOpenHistory={() => {
                calls.push('history');
            }}
            onOpenOptions={() => {
                calls.push('options');
            }}
        />);
        for (const id of ['analyze', 'scoreLink', 'history', 'options']) {
            container.querySelector<HTMLButtonElement>(`#${id}`)!.click();
        }

        expect(calls).toEqual(['analyze', 'history', 'history', 'options']);
    });

    it('interview clock: nothing before the first review, then the time since it, every second', () => {
        vi.useFakeTimers();
        const at = {ms: 100_000};
        const h = mountHeader(mk(), () => at.ms);
        expect(h.root.querySelector('time')).toBeNull();
        h.rerenderWith(mk({clockStartedAt: 100_000}));
        const time = h.$('.row time.clock');
        expect(time.textContent).toBe('0:00');
        expect(time.title).toBe('Time since the first review');
        expect(time.getAttribute('aria-label')).toBe('Time since the first review');
        expect(time.previousElementSibling!.id).toBe('status');
        at.ms += 65_000;
        void act(() => {
            vi.advanceTimersByTime(1000);
        });
        expect(h.$('time.clock').textContent).toBe('1:05');
        h.rerenderWith(mk());
        expect(h.root.querySelector('time')).toBeNull();
    });

    describe('progress bar', () => {
        it('marks done, current, skipped and pending steps with short labels and full titles; no time in it', () => {
            const h = mountHeader(mk({status: 'analyzing', progress: progress('writing', ['sending', 'thinking', 'writing'])}));
            const root = h.$('#progress');
            const items = [...root.querySelectorAll(':scope ol.progress > li')];
            expect(items.map(li => li.className)).toEqual(['done', 'skipped', 'done', 'current', '']);
            expect(items.map(li => li.querySelector('.label')!.textContent)).toEqual(['Send', 'Start', 'Think', 'Write', 'Check']);
            expect(items.map(li => li.getAttribute('title'))).toEqual(['Sending code', 'Model started', 'Thinking', 'Writing review', 'Checking result']);
            expect(items[3].getAttribute('aria-current')).toBe('step');
            expect(root.textContent).not.toMatch(/\ds/u);
        });

        it('is empty unless analyzing', () => {
            const h = mountHeader(mk({status: 'analyzing', progress: progress('sending', ['sending'])}));
            expect(h.$('#progress').childElementCount).toBe(1);
            h.rerenderWith(mk({review}));
            expect(h.$('#progress').childNodes).toHaveLength(0); // Matches #progress:empty
        });
    });
});

/**
TabList with its selection held the way the panel holds it.
*/
function mountTabs(state: PanelState = mk(), initial: TabName = 'review') {
    let selected = initial;
    const tabsFor = (next: PanelState) => (
        <TabList
            selected={selected}
            state={next}
            onSelect={tab => {
                selected = tab;
                result.rerender(tabsFor(next));
            }}
        />
    );
    const result = render(tabsFor(state));
    return {
        tab: (name: string) => result.container.querySelector<HTMLElement>(`[data-tab=${CSS.escape(name)}]`)!,
        badge: (name: string) => result.container.querySelector<HTMLElement>(`#badge-${name}`)!,
        get selected() {
            return selected;
        },
        rerenderWith(next: PanelState) {
            result.rerender(tabsFor(next));
        },
    };
}

describe('tabs', () => {
    it('are ARIA tabs: one selected, in the tab order, naming its panel', () => {
        const f = mountTabs();
        expect(['review', 'ask', 'setup'].map(n => f.tab(n).getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
        expect(['review', 'ask', 'setup'].map(n => f.tab(n).tabIndex)).toEqual([0, -1, -1]);
        expect(['review', 'ask', 'setup'].map(n => f.tab(n).getAttribute('aria-controls'))).toEqual(['panel-review', 'panel-ask', 'panel-setup']);
        f.tab('setup').click();
        expect(f.selected).toBe('setup');
        expect(f.tab('setup').getAttribute('aria-selected')).toBe('true');
        expect(f.tab('review').getAttribute('aria-selected')).toBe('false');
    });

    it('arrow keys move and wrap, Home and End jump, focus follows', () => {
        const f = mountTabs();
        const press = (key: string) => {
            const event = new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true});
            document.activeElement!.dispatchEvent(event);
            return event.defaultPrevented;
        };

        f.tab('review').focus();
        expect(press('ArrowRight')).toBe(true);
        expect(f.selected).toBe('ask');
        expect(document.activeElement).toBe(f.tab('ask'));
        press('ArrowRight');
        expect(f.selected).toBe('setup');
        press('ArrowRight'); // Wraps from Setup to Review
        expect(f.selected).toBe('review');
        expect(document.activeElement).toBe(f.tab('review'));
        press('ArrowLeft');
        expect(f.selected).toBe('setup');
        press('Home');
        expect(f.selected).toBe('review');
        expect(document.activeElement).toBe(f.tab('review'));
        press('End');
        expect(f.selected).toBe('setup');
        expect(document.activeElement).toBe(f.tab('setup'));
        expect(['review', 'ask', 'setup'].map(n => f.tab(n).getAttribute('aria-selected'))).toEqual(['false', 'false', 'true']);
        expect(['review', 'ask', 'setup'].map(n => f.tab(n).tabIndex)).toEqual([-1, -1, 0]);
        expect(press('a')).toBe(false);
    });

    it('badges: Review counts issues coloured by the worst kind, or "!" after a failure; Ask counts what is left; Setup is a dot', () => {
        const f = mountTabs();
        expect(f.badge('review').textContent).toBe('');
        expect(f.badge('ask').textContent).toBe('–');
        expect(f.badge('setup').className).toBe('badge dotb off');
        f.rerenderWith(mk({review, asked: ['What about ties?'], problem: 'Top k'}));
        expect([f.badge('review').textContent, f.badge('review').className]).toEqual(['2', 'badge sev-integrity']);
        expect([f.badge('ask').textContent, f.badge('ask').className]).toEqual(['2', 'badge acc']);
        expect(f.badge('setup').className).toBe('badge dotb');
        expect(f.tab('review').getAttribute('aria-label')).toBe('Review, 2 issues');
        expect(f.tab('ask').getAttribute('aria-label')).toBe('Ask, 2 questions left');
        expect(f.tab('setup').getAttribute('aria-label')).toBe('Setup, problem statement set');
        const withError = {...review, issues: [...review.issues, {...review.issues[0], severity: 'error' as const}]};
        f.rerenderWith(mk({review: withError}));
        expect(f.badge('review').className).toBe('badge sev-error');
        f.rerenderWith(mk({review: {...review, issues: []}}));
        expect([f.badge('review').textContent, f.badge('review').className]).toEqual(['0', 'badge ok']);
        f.rerenderWith(mk({status: 'error', review, error: {kind: 'network', message: 'x'}}));
        expect([f.badge('review').textContent, f.badge('review').className]).toEqual(['!', 'badge err']);
        expect(f.tab('review').getAttribute('aria-label')).toBe('Review, last review failed');
        f.rerenderWith(mk());
        expect([f.badge('review').textContent, f.badge('review').className]).toEqual(['', 'badge']);
    });

    it('a review arriving never switches tabs (badges change, the selection does not)', () => {
        const f = mountTabs(mk(), 'setup');
        f.rerenderWith(twoReviews());
        expect(f.selected).toBe('setup');
        expect(f.tab('setup').getAttribute('aria-selected')).toBe('true');
    });
});

const mountAsk = (state: PanelState, {jump = {onReveal: noop}, onAsk = noop}: {jump?: Jump; onAsk?: (question: string, isAsked: boolean) => void} = {}) => mount(
    s => <AskTab state={s} jump={jump} onAsk={onAsk}/>,
    state,
);

type SetupHandlers = {settings?: PanelSettings | null; onProblem?(text: string): void; onOpenHistory?(): void; onOpenOptions?(): void};

const mountSetup = (state: PanelState, handlers: SetupHandlers = {}) => mount(s => (
    <SetupTab
        state={s}
        settings={handlers.settings ?? null}
        packs={[]}
        onProblem={handlers.onProblem ?? noop}
        onPack={noop}
        onOpenHistory={handlers.onOpenHistory ?? noop}
        onOpenOptions={handlers.onOpenOptions ?? noop}
    />
), state);

describe('Ask tab', () => {
    it('shows the questions as tick-off cards with their why and line chips; NEW on questions the previous review lacked', () => {
        const {root} = mountAsk(twoReviews());
        expect(root.querySelector(':scope .ask-head h2')!.textContent).toBe('Ask next from #3');
        expect(root.querySelector('.asked-count')!.textContent).toBe('0 of 3 asked');
        const cards = [...root.querySelectorAll('li.qcard')];
        expect(cards.map(c => c.querySelector('.q')!.textContent)).toEqual(['Why a heap?', 'What about ties?', 'Can you do it in O(n)?NEW']);
        expect(cards[0].querySelector(':scope .why code')!.textContent).toBe('O(n log k)');
        expect(cards[1].querySelector('.why')).toBeNull();
        expect([...cards[0].querySelectorAll(':scope .refs .ref')].map(r => r.textContent)).toEqual(['L4', 'L12']);
        expect(cards[1].querySelector('.refs')).toBeNull();
        expect(root.querySelector('.hint')!.textContent).toContain('NEW means #3 added it.');
    });

    it('no NEW tags on a first review', () => {
        const {root} = mountAsk(mk({review}));
        expect(root.querySelector('.st')).toBeNull();
    });

    it('ticking reports the question; ticked cards sit at the bottom, marked asked, and the counter counts them', () => {
        const calls: Array<[string, boolean]> = [];
        const onAsk = (q: string, isAsked: boolean) => {
            calls.push([q, isAsked]);
        };

        const {root, rerenderWith} = mountAsk(twoReviews(), {onAsk});
        const box = root.querySelector<HTMLInputElement>(':scope li.qcard input')!;
        box.click();
        expect(calls).toEqual([['Why a heap?', true]]);
        rerenderWith({...twoReviews(), asked: ['Why a heap?']});
        const cards = [...root.querySelectorAll('li.qcard')];
        expect(cards.map(c => c.className)).toEqual(['qcard', 'qcard', 'qcard asked']);
        expect(cards[2].querySelector('.q')!.textContent).toBe('Why a heap?· asked');
        expect(cards[2].querySelector<HTMLInputElement>('input')!.checked).toBe(true);
        expect(root.querySelector('.asked-count')!.textContent).toBe('1 of 3 asked');
        cards[2].querySelector<HTMLInputElement>('input')!.click();
        expect(calls.at(-1)).toEqual(['Why a heap?', false]);
    });

    it('keeps keyboard focus on the ticked question across the re-render', () => {
        const {root, rerenderWith} = mountAsk(twoReviews());
        root.querySelectorAll<HTMLInputElement>(':scope li.qcard input')[1].focus();
        rerenderWith({...twoReviews(), asked: ['What about ties?']});
        expect((document.activeElement as HTMLInputElement).dataset.question).toBe('What about ties?');
        root.querySelector<HTMLInputElement>(':scope li.qcard input')!.focus();
        rerenderWith({...twoReviews(), asked: ['What about ties?', 'Why a heap?']});
        expect((document.activeElement as HTMLInputElement).dataset.question).toBe('Why a heap?');
        rerenderWith({...twoReviews(), asked: ['Why a heap?']});
        expect((document.activeElement as HTMLInputElement).dataset.question).toBe('Why a heap?');
    });

    it('line chips hover and reveal as on the Review tab', () => {
        const calls: unknown[] = [];
        const jump: Jump = {
            onReveal(a, b) {
                calls.push(['reveal', a, b]);
            },
            onHover(source, lines) {
                calls.push(['hover', source, lines]);
            },
        };
        const {root, rerenderWith} = mountAsk(twoReviews(), {jump});
        const chip = root.querySelector<HTMLButtonElement>('button.ref')!;
        chip.dispatchEvent(new MouseEvent('mouseenter'));
        chip.click();
        expect(calls).toEqual([['hover', 'pointer', {start: 4, end: 4}], ['reveal', 4, 4]]);
    });

    it('empty states: before a review, and a review without questions', () => {
        const {root, rerenderWith} = mountAsk(mk());
        expect(root.textContent).toBe('Questions to ask the candidate appear here after the first review.');
        rerenderWith(mk({review: {...review, questions: []}}));
        expect(root.textContent).toBe('Review #1 has no questions to ask.');
    });

    it('renders model text as text', () => {
        const {root} = mountAsk(mk({review: {...review, questions: [{question: '<img src=x onerror=alert(1)>', why: '<b>x</b>', lines: []}]}}));
        expect(root.querySelector(':scope img, :scope .qcard b')).toBeNull();
        expect(root.querySelector('.why')!.textContent).toBe('<b>x</b>');
    });
});

describe('Setup tab', () => {
    const dl = (root: HTMLElement, index: number) => {
        const list = root.querySelectorAll('dl.kv')[index];
        return Object.fromEntries([...list.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling!.textContent]));
    };

    it('last review: model, when, duration, lines and tokens in plain words', () => {
        const {root} = mountSetup(twoReviews(), {settings: {autoAnalyze: true, highlightInEditor: false, scoreScale: DEFAULT_SCALE}});
        expect(root.querySelector('h2')!.textContent).toBe('Last review #3');
        const last = dl(root, 0);
        expect(last.Model).toBe('DeepSeek-V4.1-Flash');
        expect(root.querySelector(':scope dl.kv dd')!.getAttribute('title')).toBe('deepseek-ai/DeepSeek-V4.1-Flash');
        expect(last.Reviewed).toMatch(/^\d{1,2}:\d{2}.* · took 8 s · 3 lines$/u);
        expect(last.Sent).toBe('917 tokens (640 of them cached)');
        expect(last.Received).toBe('1,104 tokens, 397 of them thinking');
    });

    it('omits zero cached and thinking parts, and says when the provider reported no usage', () => {
        const {root, rerenderWith} = mountSetup(mk({
            review: {
                ...review,
                usage: {
                    input: 1104, cached: 0, output: 20, reasoning: 0,
                },
            },
        }));
        expect(dl(root, 0).Sent).toBe('1,104 tokens');
        expect(dl(root, 0).Received).toBe('20 tokens');
        const {usage: _u, ...noUsage} = review;
        rerenderWith(mk({review: noUsage}));
        expect(dl(root, 0).Tokens).toBe('Not reported by the provider');
    });

    it('this session: review count since the first, and token totals', () => {
        const {root} = mountSetup(twoReviews());
        const session = dl(root, 1);
        expect(session.Reviews).toMatch(/^3, since \d{1,2}:\d{2}/u);
        expect(session.Tokens).toBe('5.1k sent · 7.8k received');
    });

    it('settings: auto-analyze and highlighting as read-only On/Off pills, plus History and Options buttons', () => {
        const calls: string[] = [];
        const {root} = mountSetup(twoReviews(), {
            settings: {autoAnalyze: true, highlightInEditor: false, scoreScale: DEFAULT_SCALE},
            onOpenHistory() {
                calls.push('history');
            },
            onOpenOptions() {
                calls.push('options');
            },
        });
        const pills = [...root.querySelectorAll(':scope .settings li')].map(li => [li.firstElementChild!.textContent, li.querySelector('.pill')!.textContent, li.querySelector('.pill')!.className]);
        expect(pills).toEqual([['Auto-analyze', 'On · as the candidate types', 'pill on'], ['Highlight lines in pad', 'Off', 'pill']]);
        expect(root.querySelector(':scope .settings input, :scope .settings button')).toBeNull();
        const buttons = [...root.querySelectorAll<HTMLButtonElement>(':scope .setup-actions button')];
        expect(buttons.map(b => b.textContent)).toEqual(['History', 'Options']);
        for (const b of buttons) {
            b.click();
        }

        expect(calls).toEqual(['history', 'options']);
    });

    it('shows no range warning for a pack', () => {
        const pack: Pack = {
            id: 'p', title: 'Top k', problem: 'P', reference: '', pitfalls: [], hints: [], scoring: '1: none\n6: optimal', questions: [],
        };
        const settings = {autoAnalyze: true, highlightInEditor: true, scoreScale: DEFAULT_SCALE};
        const {root} = mountSetup(mk({pack}), {settings});
        expect(root.querySelector('#pack')).not.toBeNull();
        expect(root.querySelector('#packWarning')).toBeNull();
    });

    it('before any review', () => {
        const {root} = mountSetup(mk());
        expect(root.textContent).toContain('No review yet.');
        expect(root.textContent).toContain('No reviews in this tab yet.');
        expect(root.querySelector('.pill')!.textContent).toBe('…'); // Settings not loaded yet
    });

    it('the problem field shows the worker\'s text, and hides without a pad', () => {
        const {root, rerenderWith} = mountSetup(mk({problem: 'two sum'}));
        const field = root.querySelector<HTMLElement>('#problemField')!;
        expect(root.querySelector('label[for=problem]')!.textContent).toBe('Problem statement optional, sent with each review');
        expect(root.querySelector<HTMLTextAreaElement>('textarea#problem')!.value).toBe('two sum');
        expect(field.hidden).toBe(false);
        rerenderWith(mk({status: 'no-pad'}));
        expect(field.hidden).toBe(true);
    });

    it('typing while state pushes arrive keeps the value, caret and focus; the worker\'s text lands once the field is left', () => {
        const typed: string[] = [];
        const {root, rerenderWith} = mountSetup(mk({problem: ''}), {
            onProblem(text) {
                typed.push(text);
            },
        });
        const problem = root.querySelector<HTMLTextAreaElement>('#problem')!;
        problem.focus();
        fireEvent.input(problem, {target: {value: 'abc'}});
        problem.setSelectionRange(1, 1);
        expect(typed).toEqual(['abc']);
        rerenderWith(mk({problem: 'old'}));
        expect(root.querySelector('#problem')).toBe(problem);
        expect(problem.value).toBe('abc');
        expect(document.activeElement).toBe(problem);
        expect(problem.selectionStart).toBe(1);
        problem.blur();
        rerenderWith(mk({problem: 'new'}));
        expect(problem.value).toBe('new');
    });

    it('updates the problem field when switching pads or when the panel document loses focus', () => {
        const {root, rerenderWith} = mountSetup(mk({padUrl: 'https://rustpad.io/#a', problem: 'Problem A'}));
        const problem = root.querySelector<HTMLTextAreaElement>('#problem')!;
        problem.focus();
        // Switching pads updates the field even if activeElement is still the textarea.
        rerenderWith(mk({padUrl: 'https://rustpad.io/#b', problem: 'Problem B'}));
        expect(problem.value).toBe('Problem B');

        // Losing document focus (clicking into another browser tab) preserves unsent local edits across
        // unchanged snapshot pushes, but still applies a genuine problem update from the worker.
        const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
        try {
            fireEvent.input(problem, {target: {value: 'Problem B + unsent'}});
            rerenderWith(mk({padUrl: 'https://rustpad.io/#b', problem: 'Problem B'}));
            expect(problem.value).toBe('Problem B + unsent');
            rerenderWith(mk({padUrl: 'https://rustpad.io/#b', problem: 'Problem B2'}));
            expect(problem.value).toBe('Problem B2');
        } finally {
            hasFocus.mockRestore();
        }
    });
});
