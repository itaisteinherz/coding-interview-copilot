import {act} from '@testing-library/preact';
import {render as mount} from 'preact';
import {describe, expect, it} from 'vitest';
import {announcement, ReviewTab} from '../src/sidepanel/review.js';
import type {Jump} from '../src/sidepanel/ui.js';
import type {PanelState, Review, TimelineEntry} from '../src/shared/types.js';

const review: Review = {
    score: 4.5,
    scale: {min: 1, max: 6},
    summary: {
        overall: 'Solid but untested.',
        strengths: 'Clear `Counter` use.',
        weaknesses: 'No tests.',
        complexity: 'O(n log k) time, O(n) space.',
    },
    issues: [
        {
            line: 3, endLine: null, severity: 'info', category: 'style', message: 'naming',
        },
        {
            line: null, endLine: null, severity: 'error', category: 'bug', message: 'off by one',
        },
        {
            line: 7, endLine: null, severity: 'warning', category: 'smell', message: 'long fn',
        },
        {
            line: 9, endLine: null, severity: 'info', category: 'integrity', message: 'looks pasted',
        },
    ],
    questions: [{question: 'Why a map?', why: 'Probes data structure choice', lines: [2]}],
    reviewedCode: 'x',
    reviewedVersionId: 3,
    reviewedAt: 1_700_000_000_000,
    servedBy: 'gpt-test',
};
const base: PanelState = {
    status: 'ready', snapshot: null, review: null, error: null, stale: false, problem: '', progress: null, totalUsage: null, timeline: [], changes: null, asked: [], padUrl: null, pack: null,
    clockStartedAt: null,
};
const mk = (p: Partial<PanelState> = {}): PanelState => ({...base, ...p});
const noop = () => {};
type Handlers = Partial<Jump> & {onAnalyze?(): void; onOpenOptions?(): void; onOpenHistory?(): void; onShowAsk?(): void};

/**
Renders the Review tab and returns its container; rendering into the same container again is a state push.
*/
function render(state: PanelState, handlers: Handlers = {}, container = document.createElement('div')) {
    mount(
        <ReviewTab
            state={state}
            jump={{onReveal: handlers.onReveal ?? noop, onHover: handlers.onHover}}
            onAnalyze={handlers.onAnalyze ?? noop}
            onOpenOptions={handlers.onOpenOptions ?? noop}
            onOpenHistory={handlers.onOpenHistory ?? noop}
            onShowAsk={handlers.onShowAsk ?? noop}
        />,
        container,
    );
    return container;
}

/**
Jump handlers that record each reveal and hover.
*/
const track = () => {
    const calls: unknown[] = [];
    const jump: Jump = {
        onReveal(start, end) {
            calls.push(['reveal', start, end]);
        },
        onHover(source, lines) {
            calls.push(['hover', source, lines]);
        },
    };
    return {calls, jump};
};

const bandFor = (score: number): TimelineEntry['band'] => {
    if (score <= 2) {
        return 'weak';
    }

    if (score <= 3.5) {
        return 'mixed';
    }

    return score <= 4.5 ? 'solid' : 'strong';
};

const entry = (seq: number, score: number, reviewedAt: number, change: string, durationMs?: number): TimelineEntry => ({ // eslint-disable-line max-params -- a terse fixture builder
    seq, reviewedAt, score, band: bandFor(score), durationMs, change, scale: {min: 1, max: 6},
});
const progress = {
    phase: 'sending' as const, reached: ['sending' as const], phaseStartedAt: 0, startedAt: 0,
};

/**
Review #5 of the tab (four earlier ones), compared with #4: one new issue, three the same, one fixed.
*/
const fifth = (): PanelState => mk({
    review,
    timeline: [
        entry(1, 2, review.reviewedAt - 600_000, 'first review · 3 issues'),
        entry(2, 3, review.reviewedAt - 420_000, '1 fixed'),
        entry(3, 3, review.reviewedAt - 240_000, 'no issue changes'),
        entry(4, 2.5, review.reviewedAt - 120_000, '1 fixed, 1 new'),
        entry(5, 4.5, review.reviewedAt, '1 fixed, 1 new', 8000),
    ],
    changes: {
        issues: ['same', 'same', 'new', 'same'],
        fixed: [{
            line: 5, endLine: null, severity: 'error', category: 'bug', message: 'No guard for `k <= 0`.',
        }],
        newQuestions: [true],
    },
});

describe('review card', () => {
    it('shows the four summary points as a labelled list', () => {
        const r = render(mk({review}));
        const points = r.querySelector('dl.points')!;
        expect([...points.querySelectorAll('dt')].map(d => d.textContent)).toEqual(['Overall', 'Strengths', 'Issues', 'Complexity']);
        expect([...points.querySelectorAll('dd')].map(d => d.textContent)).toEqual([
            'Solid but untested.',
            'Clear Counter use.',
            'No tests.',
            'O(n log k) time, O(n) space.',
        ]);
        expect(points.querySelectorAll('dd')[1].querySelector('code')!.textContent).toBe('Counter');
        expect(r.querySelector('.rationale')).toBeNull();
    });

    it('heads the card with the verdict word, #n, time and duration, and N NEW / N FIXED chips', () => {
        const head = render(fifth()).querySelector('.rev-head')!;
        expect(head.querySelector('.verdict')!.textContent).toBe('Solid');
        expect(head.querySelector('.verdict')!.className).toBe('verdict solid');
        expect(head.querySelector('.rev-meta')!.textContent).toMatch(/^#5 · \d{1,2}:\d{2}.* · took 8s$/u);
        expect([...head.querySelectorAll(':scope .chg .st')].map(c => c.textContent)).toEqual(['1 NEW', '1 FIXED']);
    });

    it('a first review has #1, no chips and no NEW/SAME tags', () => {
        const r = render(mk({review, timeline: [entry(1, 4.5, review.reviewedAt, 'first review · 4 issues')]}));
        expect(r.querySelector(':scope .rev-meta b')!.textContent).toBe('#1');
        expect(r.querySelector('.chg')).toBeNull();
        expect(r.querySelector(':scope .issue .st')).toBeNull();
        expect(r.querySelector('details.issue-group.fixed')).toBeNull();
    });

    it.each([
        [1, 'Weak'], [2, 'Weak'], [2.5, 'Mixed'], [3.5, 'Mixed'], [4, 'Solid'], [4.5, 'Solid'], [5, 'Strong'], [6, 'Strong'],
    ])('score %d reads %s', (score, word) => {
        expect(render(mk({review: {...review, score}})).querySelector('.verdict')!.textContent).toBe(word);
    });

    it.each([
        [2, 'Mixed'], [3.5, 'Solid'], [4, 'Strong'],
    ])('on a 1-5 scale, score %d reads %s, and the meta says / 5', (score, word) => {
        const r = render(mk({review: {...review, score, scale: {min: 1, max: 5}}}));
        expect(r.querySelector('.verdict')!.textContent).toBe(word);
        expect(r.querySelector('.rev-meta')!.getAttribute('title')).toBe(`${score} / 5 · reviewed version v3`);
    });

    it('a review saved without a scale reads out of 6', () => {
        expect(render(mk({review})).querySelector('.rev-meta')!.getAttribute('title')).toBe('4.5 / 6 · reviewed version v3');
    });

    it('carries no model, tokens or usage line (those live in Setup)', () => {
        const r = render(mk({
            review: {
                ...review,
                servedBy: 'deepseek-ai/DeepSeek-V4.1-Flash',
                usage: {
                    input: 2310, cached: 1792, output: 3104, reasoning: 2600,
                },
            },
        }));
        expect(r.querySelector('.usage')).toBeNull();
        expect(r.textContent).not.toContain('DeepSeek');
        expect(r.textContent).not.toMatch(/2\.3k|2,310|↑/u);
    });

    it('groups issues in open, collapsible sections with counts: integrity first, then error, warning, info', () => {
        const r = render(mk({review}));
        const groups = [...r.querySelectorAll<HTMLDetailsElement>('details.issue-group')];
        expect(groups.map(g => g.querySelector(':scope > summary h3')!.textContent)).toEqual(['Integrity', 'Error', 'Warning', 'Info']);
        expect(groups.map(g => g.querySelector(':scope > summary .n')!.textContent)).toEqual(['1', '1', '1', '1']);
        expect(groups.every(g => g.open)).toBe(true);
        // Rows are classed by kind: integrity rows are integrity, not their severity.
        expect([...r.querySelectorAll('.issue')].map(row => row.className)).toEqual(['issue sev-integrity', 'issue sev-error', 'issue sev-warning', 'issue sev-info']);
        const error = groups[1].querySelector('.issue')!;
        expect(error.querySelector('.line')!.textContent).toBe('—');
        expect(error.querySelector('.chip')!.textContent).toBe('bug');
        expect(groups[2].querySelector('.issue')!.textContent).toContain('L7');
        expect(groups[0].querySelector('.issue')!.textContent).toContain('looks pasted');
        // The category chip is dropped when it repeats the group name.
        expect(groups[0].querySelector('.chip')).toBeNull();
        expect(groups[2].querySelector('.chip')!.textContent).toBe('smell');
    });

    it('notes "no errors or warnings" on the Info group when there are none', () => {
        const r = render(mk({review: {...review, issues: [review.issues[0], review.issues[3]]}}));
        expect(r.querySelector(':scope details.issue-group.info .none')!.textContent).toBe('no errors or warnings');
        render(mk({review}), {}, r);
        expect(r.querySelector('.none')).toBeNull();
    });

    it('keeps a group the user collapsed collapsed across state pushes, for the same and the next review', async () => {
        const r = render(mk({review}));
        const group = (key: string) => r.querySelector<HTMLDetailsElement>(`details.issue-group.${key}`)!;
        await act(async () => {
            group('info').querySelector('summary')!.click();
            await new Promise(resolve => {
                setTimeout(resolve, 0);
            }); // The toggle event is queued
        });
        expect(group('info').open).toBe(false);
        render(mk({
            review,
            stale: true,
            snapshot: {
                code: 'y', language: 'py', versionId: 4, capturedAt: 1,
            },
        }), {}, r);
        expect(group('info').open).toBe(false);
        expect(group('error').open).toBe(true);
        render(mk({review: {...review, reviewedAt: review.reviewedAt + 1}}), {}, r);
        expect(group('info').open).toBe(false);
        // A review without info issues drops the group; it comes back collapsed.
        render(mk({review: {...review, reviewedAt: review.reviewedAt + 2, issues: [review.issues[1]]}}), {}, r);
        expect(r.querySelector('details.issue-group.info')).toBeNull();
        render(mk({review: {...review, reviewedAt: review.reviewedAt + 3}}), {}, r);
        expect(group('info').open).toBe(false);
        expect(group('warning').open).toBe(true);
    });

    it('has no questions (they are on the Ask tab)', () => {
        expect(render(mk({review})).textContent).not.toContain('Why a map?');
    });

    it('renders model output as text, not HTML', () => {
        const bad = '<img src=x onerror=alert(1)>';
        const r = render(mk({review: {...review, summary: {...review.summary, overall: bad, strengths: bad}, issues: [{...review.issues[0], message: bad}]}}));
        expect(r.querySelector('img')).toBeNull();
        expect(r.textContent).toContain(bad);
    });
});

describe('NEW / SAME / FIXED', () => {
    it('tags each issue NEW or SAME after the chip', () => {
        const r = render(fifth());
        const tagOf = (message: string) => [...r.querySelectorAll('.issue')].find(row => row.textContent.includes(message))!.querySelector('.st')!.textContent;
        expect(tagOf('naming')).toBe('SAME');
        expect(tagOf('off by one')).toBe('SAME');
        expect(tagOf('long fn')).toBe('NEW');
        expect(tagOf('looks pasted')).toBe('SAME');
    });

    it('lists the issues fixed since the previous review, struck through, tagged FIXED, neither hoverable nor clickable', () => {
        const t = track();
        const r = render(fifth(), t.jump);
        const group = r.querySelector<HTMLDetailsElement>('details.issue-group.fixed')!;
        expect(group.querySelector(':scope summary h3')!.textContent).toBe('Fixed since #4');
        const row = group.querySelector<HTMLElement>('.issue')!;
        expect(row.className).toBe('issue sev-fixed');
        expect(row.querySelector('.line')!.textContent).toBe('L5');
        expect(row.querySelector('s')!.textContent).toBe('No guard for k <= 0.');
        expect(row.querySelector(':scope s code')!.textContent).toBe('k <= 0');
        expect([...row.querySelectorAll('.chip, .st')].map(n => n.textContent)).toEqual(['bug', 'FIXED']);
        expect(row.getAttribute('role')).toBeNull();
        expect(row.hasAttribute('tabindex')).toBe(false);
        expect(row.title).toBe('');
        row.click();
        row.dispatchEvent(new MouseEvent('mouseenter'));
        row.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
        expect(t.calls).toEqual([]);
        // The fixed group comes after the current issues.
        expect([...r.querySelectorAll('details.issue-group')].at(-1)).toBe(group);
    });
});

describe('earlier timeline', () => {
    it('lists earlier reviews newest first: time, score in its band colour, ▲/▼/= and the change text', () => {
        const section = render(fifth()).querySelector('section.earlier')!;
        expect(section.querySelector('h2')!.textContent).toBe('Earlier 4');
        const rows = [...section.querySelectorAll(':scope .rail li')];
        const cell = (li: Element, selector: string) => li.querySelector(selector)!;
        expect(rows.map(li => [cell(li, '.s').textContent, cell(li, '.s').className, cell(li, '.d').textContent, cell(li, '.d').className, cell(li, '.c').textContent])).toEqual([
            ['2.5', 's mixed', '▼', 'd down', '1 fixed, 1 new'],
            ['3', 's mixed', '=', 'd flat', 'no issue changes'],
            ['3', 's mixed', '▲', 'd up', '1 fixed'],
            ['2', 's weak', '·', 'd flat', 'first review · 3 issues'],
        ]);
        expect(rows.map(li => li.querySelector('.d')!.getAttribute('title'))).toEqual(['Down from 3', 'Same as 3', 'Up from 2', 'First review in this tab']);
        expect(rows[0].querySelector('.t')!.textContent).toMatch(/\d{1,2}:\d{2}/u);
    });

    it('shows each earlier score out of its own scale, with no ▲/▼ across a scale change', () => {
        const scale = {min: 0, max: 100};
        const section = render(mk({
            review: {...review, score: 80, scale},
            timeline: [
                entry(1, 4, review.reviewedAt - 240_000, 'first review · 3 issues'),
                {...entry(2, 60, review.reviewedAt - 120_000, '1 fixed'), scale},
                {...entry(3, 80, review.reviewedAt, '1 fixed'), scale},
            ],
        })).querySelector('section.earlier')!;
        const rows = [...section.querySelectorAll(':scope .rail li')];
        expect(rows.map(li => li.getAttribute('title'))).toEqual(['#2 · 60 / 100 · 1 fixed', '#1 · 4 / 6 · first review · 3 issues']);
        expect(rows.map(li => [li.querySelector('.d')!.textContent, li.querySelector('.d')!.getAttribute('title')])).toEqual([
            ['·', 'The score range changed'],
            ['·', 'First review in this tab'],
        ]);
    });

    it('ends with a link to the whole session in History', () => {
        let opened = 0;
        const r = render(fifth(), {
            onOpenHistory() {
                opened++;
            },
        });
        const link = r.querySelector<HTMLButtonElement>(':scope section.earlier button.all')!;
        expect(link.textContent).toBe('See the whole session in History →');
        link.click();
        expect(opened).toBe(1);
    });

    it('is absent for a first review', () => {
        const r = render(mk({review, timeline: [entry(1, 4.5, review.reviewedAt, 'x')]}));
        expect(r.querySelector('section.earlier')).toBeNull();
    });
});

describe('count line', () => {
    const issue = (severity: Review['issues'][number]['severity'], category: Review['issues'][number]['category'] = 'bug') => ({
        line: 1, endLine: null, severity, category, message: 'm',
    });

    it('counts severities, then integrity, then questions', () => {
        const r = render(mk({
            review: {
                ...review,
                issues: [issue('error'), issue('error'), issue('error'), issue('warning'), issue('info'), issue('info'), issue('warning', 'integrity')],
                questions: [...review.questions, ...review.questions],
            },
        }));
        expect(r.querySelector('.counts')!.textContent).toBe('3 errors · 1 warning · 2 info · 1 integrity · 2 questions');
        render(mk({review: {...review, issues: [], questions: []}}), {}, r);
        expect(r.querySelector('.counts')!.textContent).toBe('No issues found');
    });

    it('issue counts jump to their section in the panel and open it; the question count opens the Ask tab', () => {
        const r = document.createElement('div');
        document.body.replaceChildren(r);
        const scrolled: Element[] = [];
        const original = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (this: Element) {
            scrolled.push(this);
        };

        let asks = 0;
        try {
            render(mk({review}), {
                onShowAsk() {
                    asks++;
                },
            }, r);
            const warning = r.querySelector<HTMLDetailsElement>('details.issue-group.warning')!;
            warning.open = false;
            const jumps = [...r.querySelectorAll<HTMLButtonElement>(':scope .counts button.jump')];
            expect(jumps.map(j => j.textContent)).toEqual(['1 error', '1 warning', '1 info', '1 integrity', '1 question']);
            jumps[1].click();
            expect(scrolled).toEqual([warning]);
            expect(warning.open).toBe(true);
            jumps[4].click();
            expect(asks).toBe(1);
            expect(scrolled).toHaveLength(1);
        } finally {
            Element.prototype.scrollIntoView = original;
        }
    });
});

describe('empty states', () => {
    it.each([
        ['empty', 'The pad is empty.', undefined],
        ['no-pad', 'Open a pad in this tab to start.', 'Pad already open? Reload the tab. Not on rustpad.io? Add the site in Options.'],
        ['no-editor', 'Couldn\'t find a supported editor on this page', 'Reload the tab once the pad has loaded.'],
    ] as const)('status %s: says so, with a hint where one helps', (status, text, hint) => {
        const r = render(mk({status}));
        expect(r.querySelector('.status-text')!.textContent).toContain(text);
        expect(r.querySelector(':scope .status-text + .hint')?.textContent).toBe(hint);
    });

    it('before the first review: a prompt and the outline of the timeline to come', () => {
        const r = render(mk({
            snapshot: {
                code: 'x', language: 'py', versionId: 1, capturedAt: 0,
            },
        }));
        expect(r.textContent).toContain('No review yet.');
        expect(r.querySelector('.ghostline')!.textContent).toContain('Your review timeline will appear here');
    });

    it('a first run shows "Reviewing N lines…" pointing at the bar above, and no progress bar of its own', () => {
        const snapshot = (code: string) => ({
            code, language: 'py', versionId: 1, capturedAt: 0,
        });
        const r = render(mk({status: 'analyzing', snapshot: snapshot('a\nb\nc'), progress}));
        expect(r.querySelector('.first-run')!.textContent).toBe('Reviewing 3 lines… progress is in the bar above.');
        render(mk({status: 'analyzing', snapshot: snapshot('a'), progress}), {}, r);
        expect(r.querySelector('.first-run')!.textContent).toBe('Reviewing 1 line… progress is in the bar above.');
        render(mk({status: 'analyzing', review, progress}), {}, r);
        expect(r.querySelector('ol.progress')).toBeNull();
    });
});

describe('alerts, re-review and code changed', () => {
    it.each([
        ['no-key', 'No API key set', ['Open options', 'Retry']],
        ['auth', 'API key rejected', ['Open options', 'Retry']],
        ['bad-model', 'Model settings not accepted', ['Open options', 'Retry']],
        ['rate-limit', 'Provider rate limit reached', ['Retry']],
        ['network', 'Couldn\'t reach the provider', ['Retry']],
        ['incomplete', 'The review was cut off', ['Retry']],
        ['bad-output', 'The model returned an unusable review', ['Retry']],
        ['refusal', 'The model declined to review', []],
        ['too-large', 'Code too long to review', []],
    ] as const)('%s: an alert with its headline, the provider text and its actions', (kind, headline, actions) => {
        const r = render(mk({status: 'error', error: {kind, message: 'provider says no'}}));
        const alert = r.querySelector('.alert')!;
        expect(alert.querySelector('.alert-title')!.textContent).toBe(headline);
        expect(alert.querySelector('.alert-detail')!.textContent).toBe('provider says no');
        expect([...alert.querySelectorAll('button')].map(b => b.textContent)).toEqual(actions);
        // Provider text that only repeats the headline is dropped (no-key explains instead).
        render(mk({status: 'error', error: {kind, message: `${headline}. Do something.`}}), {}, r);
        expect(r.querySelector(':scope .alert-detail')?.textContent).toBe(kind === 'no-key' ? 'Reviews need an API key. It stays in this browser and is sent only to the provider.' : undefined);
    });

    it('Open options and Retry call their handlers', () => {
        const calls: string[] = [];
        const options = {
            onAnalyze() {
                calls.push('analyze');
            },
            onOpenOptions() {
                calls.push('options');
            },
        };
        const r = render(mk({status: 'error', error: {kind: 'no-key', message: 'm'}}), options);
        for (const b of r.querySelectorAll<HTMLButtonElement>(':scope .alert button')) {
            b.click();
        }

        render(mk({status: 'error', error: {kind: 'network', message: 'm'}}), options, r);
        r.querySelector<HTMLButtonElement>(':scope .alert button')!.click();
        expect(calls).toEqual(['options', 'analyze', 'analyze']);
    });

    it('a failure keeps the previous review visible and dimmed, below the alert', () => {
        const r = render(mk({status: 'error', review, error: {kind: 'network', message: 'Network down'}}));
        expect(r.querySelector(':scope .alert .alert-note')!.textContent).toMatch(/^Showing the previous review \(#1, from .*\) below, dimmed\.$/u);
        expect(r.querySelector('.rev')!.classList.contains('dimmed')).toBe(true);
        expect(r.firstElementChild!.className).toBe('alert');
        render(mk({status: 'error', error: {kind: 'network', message: 'm'}}), {}, r);
        expect(r.querySelector('.alert-note')).toBeNull();
    });

    it('a re-review over a shown review: a "#6 reviewing" card, then the old review dimmed under "Still showing #5 until #6 lands"', () => {
        const state = {
            ...fifth(),
            status: 'analyzing' as const,
            stale: true,
            auto: 'on' as const,
            progress: {...progress, isAuto: true},
            snapshot: {
                code: 'x', language: 'py', versionId: 9, capturedAt: review.reviewedAt + 120_000,
            },
        };
        const r = render(state);
        const pend = r.firstElementChild!;
        expect(pend.className).toBe('pend');
        expect(pend.querySelector('b')!.textContent).toBe('#6 reviewing');
        expect(pend.textContent).toMatch(/· code changed \d{1,2}:\d{2}/u);
        expect(pend.querySelector('.pend-note')!.textContent).toBe('Updating automatically… progress is in the bar above.');
        const card = r.querySelector('.rev')!;
        expect(card.classList.contains('dimmed')).toBe(true);
        expect(card.querySelector('.hold')!.textContent).toBe('Still showing #5 until #6 lands');
        // A manual re-run says so, even with auto-analyze on.
        render({...state, progress: {...progress, isAuto: false}}, {}, r);
        expect(r.querySelector('.pend-note')!.textContent).toBe('Analyze was clicked… progress is in the bar above.');
        expect(r.querySelector('.stale')).toBeNull();
    });

    it('rows of a dimmed review still reveal', () => {
        const t = track();
        render({...fifth(), status: 'analyzing', progress}, t.jump).querySelector<HTMLElement>('.issue[role=button]')!.click();
        expect(t.calls).toEqual([['reveal', 9, 9]]);
    });

    it('code changed with auto-analyze off: a banner with Re-analyze; the review below is dimmed', () => {
        const snapshot = {
            code: '', language: 'js', versionId: 5, capturedAt: 0,
        };
        let analyzed = 0;
        const options = {
            onAnalyze() {
                analyzed++;
            },
        };
        const r = render({...fifth(), snapshot, stale: true}, options);
        const banner = r.querySelector('.stale')!;
        expect(banner.querySelector('b')!.textContent).toBe('Code changed since #5');
        expect(banner.querySelector('.pend-note')!.textContent).toMatch(/^\d{1,2}:\d{2}.* · Auto-analyze is off\. #5 below may be out of date\.$/u);
        const button = banner.querySelector<HTMLButtonElement>('button')!;
        expect(button.textContent).toBe('Re-analyze');
        button.click();
        expect(analyzed).toBe(1);
        expect(r.querySelector('.rev')!.classList.contains('dimmed')).toBe(true);
        render({...fifth(), snapshot}, options, r);
        expect(r.querySelector('.stale')).toBeNull();
        expect(r.querySelector('.rev')!.classList.contains('dimmed')).toBe(false);
    });

    it('with Auto-analyze updating, the code-changed banner is a passive note with no button', () => {
        const snapshot = {
            code: 'x', language: 'js', versionId: 5, capturedAt: 0,
        };
        const r = render(mk({
            review, snapshot, stale: true, auto: 'on',
        }));
        const banner = r.querySelector('.stale')!;
        expect(banner.querySelector('.pend-note')!.textContent).toMatch(/ · Updating automatically…$/u);
        expect(banner.querySelector('button')).toBeNull();
        // Auto on but backed off after a failure: the manual prompt comes back, and auto-analyze is not called off
        render(mk({
            review, snapshot, stale: true, auto: 'backed-off',
        }), {}, r);
        expect(r.querySelector(':scope .stale button')!.textContent).toBe('Re-analyze');
        expect(r.querySelector(':scope .stale .pend-note')!.textContent).toMatch(/ · The automatic review failed; it runs again when the code changes\. #\d+ below may be out of date\.$/u);
    });

    it('shows no code-changed banner without a review, when current, or on an empty/no-editor pad', () => {
        const snapshot = {
            code: '', language: 'js', versionId: 5, capturedAt: 0,
        };
        expect(render(mk({review, snapshot, stale: false})).textContent).not.toContain('Code changed');
        expect(render(mk({snapshot, stale: true})).textContent).not.toContain('Code changed');
        expect(render(mk({
            status: 'empty', review, snapshot, stale: true, auto: 'on',
        })).textContent).not.toContain('Updating automatically');
        const noEditor = render(mk({
            status: 'no-editor', review, error: {kind: 'network', message: 'm'}, snapshot, stale: true,
        }));
        expect(noEditor.querySelector('.rev')).toBeNull();
        expect(noEditor.querySelector('.alert')).toBeNull();
    });
});

describe('click to jump', () => {
    const withIssues = (...issues: Review['issues']) => mk({review: {...review, issues}});
    const issue = (over: Partial<Review['issues'][number]>): Review['issues'][number] => ({
        line: 9, endLine: 11, severity: 'info', category: 'style', message: 'x', ...over,
    });

    it('a row with a line is a button: click, Enter and Space reveal its lines; Space does not scroll the panel', () => {
        const t = track();
        const r = render(withIssues(issue({}), issue({endLine: null})), t.jump);
        const [range, single] = r.querySelectorAll<HTMLElement>('.issue');
        expect(range.getAttribute('role')).toBe('button');
        expect(range.tabIndex).toBe(0);
        expect([range.title, single.title]).toEqual(['Show L9–11 in editor', 'Show L9 in editor']);
        range.click();
        single.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
        const space = new KeyboardEvent('keydown', {key: ' ', bubbles: true, cancelable: true});
        range.dispatchEvent(space);
        expect(t.calls).toEqual([['reveal', 9, 11], ['reveal', 9, 9], ['reveal', 9, 11]]);
        expect(space.defaultPrevented).toBe(true);
        expect(r.querySelector(':scope .rev .hint')!.textContent).toBe('Hover a row to highlight it in the pad; click to jump there.');
    });

    it.each([
        ['rows without a line', withIssues(issue({line: null, endLine: null}))],
    ])('%s neither reveal nor highlight', (_, state) => {
        const t = track();
        const r = render(state, t.jump);
        const row = r.querySelector<HTMLElement>('.issue')!;
        expect(row.getAttribute('role')).toBeNull();
        expect(row.hasAttribute('tabindex')).toBe(false);
        row.click();
        row.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
        row.dispatchEvent(new MouseEvent('mouseenter'));
        expect(t.calls).toEqual([]);
        expect(r.querySelector(':scope .rev .hint')).toBeNull();
    });

    it('a state push while the pointer is over a row keeps the row and its highlight', () => {
        const t = track();
        const state = withIssues(issue({}));
        const r = render(state, t.jump);
        const row = r.querySelector<HTMLElement>('.issue[role=button]')!;
        row.dispatchEvent(new MouseEvent('mouseenter'));
        for (const [code, versionId] of [['x y', 9], ['x y z', 10]] as const) {
            render({
                ...state,
                stale: true,
                snapshot: {
                    code, language: 'py', versionId, capturedAt: versionId,
                },
            }, t.jump, r);
        }

        expect(r.querySelector('.issue[role=button]')).toBe(row);
        expect(r.contains(row)).toBe(true);
        expect(t.calls).toEqual([['hover', 'pointer', {start: 9, end: 11}]]);
    });
});

describe('announcement', () => {
    it('announces a finished review and a failure, nothing otherwise', () => {
        expect(announcement(mk({review}))).toBe('Review ready: 4.5 / 6, Solid. 1 error · 1 warning · 1 info · 1 integrity · 1 question');
        expect(announcement(mk({review: {...review, score: 73, scale: {min: 0, max: 100}}}))).toMatch(/^Review ready: 73 \/ 100, Strong\. /u);
        expect(announcement(mk({status: 'error', error: {kind: 'network', message: 'm'}}))).toBe('Review failed: Couldn\'t reach the provider');
        expect(announcement(mk({status: 'analyzing', review}))).toBe('');
        expect(announcement(mk({review, stale: true}))).toBe('');
        expect(announcement(mk())).toBe('');
    });
});
