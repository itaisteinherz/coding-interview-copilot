import {describe, expect, it} from 'vitest';
import {renderAsk} from '../src/sidepanel/ask.js';
import {
    renderHeader,
    renderStepper,
    sparkline,
    statusOf,
    syncAnalyze,
    tickElapsed,
} from '../src/sidepanel/header.js';
import {renderSetup, syncProblem} from '../src/sidepanel/setup.js';
import {initTabs, renderBadges} from '../src/sidepanel/tabs.js';
import type {PanelState, Review, TimelineEntry} from '../src/shared/types.js';

const review: Review = {
    score: 5,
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
    status: 'ready', snapshot: null, review: null, error: null, stale: false, problem: '', progress: null, totalUsage: null, timeline: [], changes: null, asked: [], padUrl: null,
};
const mk = (p: Partial<PanelState> = {}): PanelState => ({...base, ...p});
const entry = (seq: number, score: number, reviewedAt: number, durationMs?: number): TimelineEntry => ({
    seq, reviewedAt, score, band: score <= 2 ? 'weak' : 'solid', durationMs, issues: [], questions: [], change: 'c',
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

function headerParts() {
    return {
        score: document.createElement('span'),
        spark: document.createElement('span'),
        status: document.createElement('span'),
        scoreLink: document.createElement('button'),
    };
}

describe('header', () => {
    it('score badge: "– /6" before any review, "5 /6" for a first one, "4 → 5 ▲1" once an earlier one exists', () => {
        const h = headerParts();
        renderHeader(h, mk());
        expect(h.score.textContent).toBe('– /6');
        expect(h.score.className).toBe('score none');
        expect(h.score.dataset.score).toBeUndefined();
        renderHeader(h, mk({review, timeline: [entry(1, 5, review.reviewedAt)]}));
        expect(h.score.textContent).toBe('5 /6');
        expect(h.score.className).toBe('score strong');
        expect(h.score.dataset.score).toBe('5');
        renderHeader(h, twoReviews());
        expect(h.score.textContent).toBe('4→5▲1');
        expect(h.score.querySelector('.delta')!.className).toBe('delta up');
        expect(h.scoreLink.title).toBe('#3 scored 5/6 Strong, up from 4. Scores in this tab: 2, 4, 5. Open this session in History');
    });

    it('a drop reads ▼ with the half point, no change reads =', () => {
        const h = headerParts();
        renderHeader(h, mk({review: {...review, score: 3.5}, timeline: [entry(1, 4, 1), entry(2, 3.5, review.reviewedAt)]}));
        expect(h.score.querySelector('.delta')!.textContent).toBe('▼0.5');
        renderHeader(h, mk({review: {...review, score: 4}, timeline: [entry(1, 4, 1), entry(2, 4, review.reviewedAt)]}));
        expect(h.score.querySelector('.delta')!.textContent).toBe('=');
    });

    it('sparkline: one point per review, oldest to newest, the newest in its band colour; a hollow pending point while analyzing', () => {
        const spark = sparkline(twoReviews());
        const points = spark.querySelector('polyline')!.getAttribute('points')!.split(' ').map(p => p.split(',').map(Number));
        expect(points).toHaveLength(3);
        expect(points[0][0]).toBeLessThan(points[2][0]);
        expect(points[0][1]).toBeGreaterThan(points[2][1]); // Higher score, higher point
        expect(spark.querySelector('.spark-last')!.getAttribute('class')).toBe('spark-last strong');
        expect(spark.querySelector('.spark-pending')).toBeNull();
        const running = sparkline({...twoReviews(), status: 'analyzing', progress: progress('sending', ['sending'])});
        expect(running.querySelector('.spark-pending')).not.toBeNull();
        expect(sparkline(mk()).querySelector('.spark-base')).not.toBeNull();
        expect(sparkline(mk()).querySelector('circle')).toBeNull();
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

    it('renders the status with a coloured dot; the tick updates only the seconds', () => {
        const h = headerParts();
        const state = mk({status: 'analyzing', review, progress: progress('thinking', ['sending', 'thinking'])});
        renderHeader(h, state, 3000);
        expect(h.status.className).toBe('status busy');
        expect(h.status.querySelector('.dot')!.className).toBe('dot busy');
        const word = h.status.querySelector('.word')!;
        expect(word.textContent).toBe('2s');
        tickElapsed(h.status, state, 8000);
        expect(h.status.querySelector('.word')).toBe(word);
        expect(word.textContent).toBe('7s');
        tickElapsed(h.status, mk({review}), 9000);
        expect(word.textContent).toBe('7s');
    });

    it('Analyze reads "Analyzing" with a spinner and is busy and disabled while a review runs', () => {
        const button = document.createElement('button');
        syncAnalyze(button, mk({review}));
        expect(button.textContent).toBe('Analyze');
        expect(button.disabled).toBe(false);
        expect(button.getAttribute('aria-busy')).toBe('false');
        syncAnalyze(button, mk({status: 'analyzing', progress: progress('sending', ['sending'])}));
        expect(button.textContent).toBe('Analyzing');
        expect(button.querySelector('.spinner')).not.toBeNull();
        expect(button.disabled).toBe(true);
        expect(button.getAttribute('aria-busy')).toBe('true');
        expect(button.title).toBe('A review is running');
        for (const status of ['no-pad', 'no-editor', 'empty'] as const) {
            syncAnalyze(button, mk({status}));
            expect(button.disabled).toBe(true);
            expect(button.textContent).toBe('Analyze');
        }
    });

    describe('progress bar', () => {
        it('marks done, current, skipped and pending steps with short labels and full titles; no time in it', () => {
            const root = document.createElement('div');
            renderStepper(root, mk({status: 'analyzing', progress: progress('writing', ['sending', 'thinking', 'writing'])}));
            const items = [...root.querySelectorAll(':scope ol.progress > li')];
            expect(items.map(li => li.className)).toEqual(['done', 'skipped', 'done', 'current', '']);
            expect(items.map(li => li.querySelector('.label')!.textContent)).toEqual(['Send', 'Start', 'Think', 'Write', 'Check']);
            expect(items.map(li => li.getAttribute('title'))).toEqual(['Sending code', 'Model started', 'Thinking', 'Writing review', 'Checking result']);
            expect(items[3].getAttribute('aria-current')).toBe('step');
            expect(root.textContent).not.toMatch(/\ds/u);
        });

        it('is empty unless analyzing', () => {
            const root = document.createElement('div');
            renderStepper(root, mk({status: 'analyzing', progress: progress('sending', ['sending'])}));
            expect(root.childElementCount).toBe(1);
            renderStepper(root, mk({review}));
            expect(root.childElementCount).toBe(0);
        });
    });
});

function tabsFixture() {
    document.body.innerHTML = `
        <div role="tablist" id="list">
            <button role="tab" data-tab="review" aria-controls="p-review">Review<span class="badge" id="b-review"></span></button>
            <button role="tab" data-tab="ask" aria-controls="p-ask">Ask<span class="badge" id="b-ask"></span></button>
            <button role="tab" data-tab="setup" aria-controls="p-setup">Setup<span class="badge" id="b-setup"></span></button>
        </div>
        <section role="tabpanel" id="p-review"></section><section role="tabpanel" id="p-ask"></section><section role="tabpanel" id="p-setup"></section>`;
    const $ = (id: string) => document.querySelector<HTMLElement>(`#${id}`)!;
    return {
        list: $('list'),
        tab: (name: string) => document.querySelector<HTMLElement>(`[data-tab=${CSS.escape(name)}]`)!,
        panel: (name: string) => $(`p-${name}`),
        badges: {review: $('b-review'), ask: $('b-ask'), setup: $('b-setup')},
    };
}

function memoryStorage(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    return {
        data,
        getItem: (k: string) => data.get(k) ?? null,
        setItem(k: string, v: string) {
            data.set(k, v);
        },
    };
}

describe('tabs', () => {
    it('are ARIA tabs: one selected, in the tab order, its panel shown', () => {
        const f = tabsFixture();
        initTabs(f.list, {key: 'k'});
        expect(['review', 'ask', 'setup'].map(n => f.tab(n).getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
        expect(['review', 'ask', 'setup'].map(n => f.tab(n).tabIndex)).toEqual([0, -1, -1]);
        expect(['review', 'ask', 'setup'].map(n => f.panel(n).hidden)).toEqual([false, true, true]);
        f.tab('setup').click();
        expect(f.tab('setup').getAttribute('aria-selected')).toBe('true');
        expect(f.panel('setup').hidden).toBe(false);
        expect(f.panel('review').hidden).toBe(true);
    });

    it('arrow keys move and wrap, Home and End jump, focus follows', () => {
        const f = tabsFixture();
        const tabs = initTabs(f.list, {key: 'k'});
        const press = (key: string) => {
            const event = new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true});
            document.activeElement!.dispatchEvent(event);
            return event.defaultPrevented;
        };

        f.tab('review').focus();
        expect(press('ArrowRight')).toBe(true);
        expect(tabs.selected).toBe('ask');
        expect(document.activeElement).toBe(f.tab('ask'));
        press('ArrowRight');
        press('ArrowRight');
        expect(tabs.selected).toBe('review');
        press('ArrowLeft');
        expect(tabs.selected).toBe('setup');
        press('Home');
        expect(tabs.selected).toBe('review');
        press('End');
        expect(tabs.selected).toBe('setup');
        expect(press('a')).toBe(false);
    });

    it('remembers the selected tab per panel and tolerates storage that throws', () => {
        const storage = memoryStorage({'k.7': 'ask'});
        const f = tabsFixture();
        const tabs = initTabs(f.list, {storage, key: 'k.7'});
        expect(tabs.selected).toBe('ask');
        f.tab('setup').click();
        expect(storage.data.get('k.7')).toBe('setup');
        const broken = {
            getItem(): string | null {
                throw new Error('blocked');
            },
            setItem() {
                throw new Error('blocked');
            },
        };
        const g = tabsFixture();
        const other = initTabs(g.list, {storage: broken, key: 'k'});
        expect(other.selected).toBe('review');
        g.tab('ask').click();
        expect(other.selected).toBe('ask');
        const h = tabsFixture();
        expect(initTabs(h.list, {storage: memoryStorage({k: 'bogus'}), key: 'k'}).selected).toBe('review');
    });

    it('badges: Review counts issues coloured by the worst kind, or "!" after a failure; Ask counts what is left; Setup is a dot', () => {
        const f = tabsFixture();
        renderBadges(f.badges, mk());
        expect(f.badges.review.textContent).toBe('');
        expect(f.badges.ask.textContent).toBe('–');
        expect(f.badges.setup.className).toBe('badge dotb off');
        renderBadges(f.badges, mk({review, asked: ['What about ties?'], problem: 'Top k'}));
        expect([f.badges.review.textContent, f.badges.review.className]).toEqual(['2', 'badge sev-integrity']);
        expect([f.badges.ask.textContent, f.badges.ask.className]).toEqual(['2', 'badge acc']);
        expect(f.badges.setup.className).toBe('badge dotb');
        expect(f.tab('review').getAttribute('aria-label')).toBe('Review, 2 issues');
        expect(f.tab('ask').getAttribute('aria-label')).toBe('Ask, 2 questions left');
        expect(f.tab('setup').getAttribute('aria-label')).toBe('Setup, problem statement set');
        const withError = {...review, issues: [...review.issues, {...review.issues[0], severity: 'error' as const}]};
        renderBadges(f.badges, mk({review: withError}));
        expect(f.badges.review.className).toBe('badge sev-error');
        renderBadges(f.badges, mk({review: {...review, issues: []}}));
        expect([f.badges.review.textContent, f.badges.review.className]).toEqual(['0', 'badge ok']);
        renderBadges(f.badges, mk({status: 'error', review, error: {kind: 'network', message: 'x'}}));
        expect([f.badges.review.textContent, f.badges.review.className]).toEqual(['!', 'badge err']);
        expect(f.tab('review').getAttribute('aria-label')).toBe('Review, last review failed');
    });

    it('a review arriving never switches tabs (badges change, the selection does not)', () => {
        const f = tabsFixture();
        const tabs = initTabs(f.list, {key: 'k'});
        f.tab('setup').click();
        renderBadges(f.badges, twoReviews());
        expect(tabs.selected).toBe('setup');
        expect(f.panel('setup').hidden).toBe(false);
    });
});

describe('Ask tab', () => {
    it('shows the questions as tick-off cards with their why and line chips; NEW on questions the previous review lacked', () => {
        const root = document.createElement('div');
        renderAsk(root, twoReviews());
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
        const root = document.createElement('div');
        renderAsk(root, mk({review}));
        expect(root.querySelector('.st')).toBeNull();
    });

    it('ticking reports the question; ticked cards sit at the bottom, marked asked, and the counter counts them', () => {
        const root = document.createElement('div');
        document.body.replaceChildren(root);
        const calls: Array<[string, boolean]> = [];
        const onAsk = (q: string, isAsked: boolean) => {
            calls.push([q, isAsked]);
        };

        renderAsk(root, twoReviews(), {onAsk});
        const box = root.querySelector<HTMLInputElement>(':scope li.qcard input')!;
        box.click();
        expect(calls).toEqual([['Why a heap?', true]]);
        renderAsk(root, {...twoReviews(), asked: ['Why a heap?']}, {onAsk});
        const cards = [...root.querySelectorAll('li.qcard')];
        expect(cards.map(c => c.className)).toEqual(['qcard', 'qcard', 'qcard asked']);
        expect(cards[2].querySelector('.q')!.textContent).toBe('Why a heap?· asked');
        expect(cards[2].querySelector<HTMLInputElement>('input')!.checked).toBe(true);
        expect(root.querySelector('.asked-count')!.textContent).toBe('1 of 3 asked');
        cards[2].querySelector<HTMLInputElement>('input')!.click();
        expect(calls.at(-1)).toEqual(['Why a heap?', false]);
    });

    it('keeps keyboard focus on the ticked question across the re-render', () => {
        const root = document.createElement('div');
        document.body.replaceChildren(root);
        renderAsk(root, twoReviews());
        root.querySelectorAll<HTMLInputElement>(':scope li.qcard input')[1].focus();
        renderAsk(root, {...twoReviews(), asked: ['What about ties?']});
        expect((document.activeElement as HTMLInputElement).dataset.question).toBe('What about ties?');
    });

    it('line chips hover and reveal as on the Review tab; plain text without reviewedCode', () => {
        const root = document.createElement('div');
        const calls: unknown[] = [];
        renderAsk(root, twoReviews(), {
            jump: {
                onReveal(a, b) {
                    calls.push(['reveal', a, b]);
                },
                onHover(source, lines) {
                    calls.push(['hover', source, lines]);
                },
            },
        });
        const chip = root.querySelector<HTMLButtonElement>('button.ref')!;
        expect(chip.title).toBe('Show L4 in editor');
        chip.dispatchEvent(new MouseEvent('mouseenter'));
        chip.click();
        chip.dispatchEvent(new MouseEvent('mouseleave'));
        expect(calls).toEqual([['hover', 'pointer', {start: 4, end: 4}], ['reveal', 4, 4], ['hover', 'pointer', null]]);
        const {reviewedCode: _dropped, ...legacy} = review;
        renderAsk(root, mk({review: legacy as unknown as Review}), {jump: {onReveal() {}}});
        expect(root.querySelector('button.ref')).toBeNull();
        expect(root.querySelector('.ref')!.textContent).toBe('L4');
    });

    it('empty states: before a review, and a review without questions', () => {
        const root = document.createElement('div');
        renderAsk(root, mk());
        expect(root.textContent).toBe('Questions to ask the candidate appear here after the first review.');
        renderAsk(root, mk({review: {...review, questions: []}}));
        expect(root.textContent).toBe('Review #1 has no questions to ask.');
    });

    it('renders model text as text', () => {
        const root = document.createElement('div');
        renderAsk(root, mk({review: {...review, questions: [{question: '<img src=x onerror=alert(1)>', why: '<b>x</b>', lines: []}]}}));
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
        const root = document.createElement('div');
        renderSetup(root, twoReviews(), {settings: {autoAnalyze: true, highlightInEditor: false}});
        expect(root.querySelector('h2')!.textContent).toBe('Last review #3');
        const last = dl(root, 0);
        expect(last.Model).toBe('DeepSeek-V4.1-Flash');
        expect(root.querySelector(':scope dl.kv dd')!.getAttribute('title')).toBe('deepseek-ai/DeepSeek-V4.1-Flash');
        expect(last.Reviewed).toMatch(/^\d{1,2}:\d{2}.* · took 8 s · 3 lines$/u);
        expect(last.Sent).toBe('917 tokens (640 of them cached)');
        expect(last.Received).toBe('1,104 tokens, 397 of them thinking');
    });

    it('omits zero cached and thinking parts, and says when the provider reported no usage', () => {
        const root = document.createElement('div');
        renderSetup(root, mk({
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
        renderSetup(root, mk({review: noUsage}));
        expect(dl(root, 0).Tokens).toBe('Not reported by the provider');
    });

    it('this session: review count since the first, and token totals', () => {
        const root = document.createElement('div');
        renderSetup(root, twoReviews());
        const session = dl(root, 1);
        expect(session.Reviews).toMatch(/^3, since \d{1,2}:\d{2}/u);
        expect(session.Tokens).toBe('5.1k sent · 7.8k received');
    });

    it('settings: auto-analyze and highlighting as read-only On/Off pills, plus History and Options buttons', () => {
        const root = document.createElement('div');
        const calls: string[] = [];
        renderSetup(root, twoReviews(), {
            settings: {autoAnalyze: true, highlightInEditor: false},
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

    it('before any review', () => {
        const root = document.createElement('div');
        renderSetup(root, mk());
        expect(root.textContent).toContain('No review yet.');
        expect(root.textContent).toContain('No reviews in this tab yet.');
        expect(root.querySelector('.pill')!.textContent).toBe('…'); // Settings not loaded yet
    });

    it('the problem field shows the worker\'s text unless focused, and hides without a pad', () => {
        const field = document.createElement('div');
        const problem = document.createElement('textarea');
        field.append(problem);
        document.body.replaceChildren(field);
        syncProblem(field, problem, mk({problem: 'two sum'}));
        expect(problem.value).toBe('two sum');
        problem.focus();
        problem.value = 'typing';
        syncProblem(field, problem, mk({problem: 'old'}));
        expect(problem.value).toBe('typing');
        expect(field.hidden).toBe(false);
        syncProblem(field, problem, mk({status: 'no-pad'}));
        expect(field.hidden).toBe(true);
    });
});
