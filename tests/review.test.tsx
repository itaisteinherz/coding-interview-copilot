import {act} from '@testing-library/preact';
import {render as mount} from 'preact';
import {describe, expect, it} from 'vitest';
import {announcement, ReviewTab} from '../src/sidepanel/review.js';
import type {Jump} from '../src/sidepanel/ui.js';
import type {PanelState, Review, TimelineEntry} from '../src/shared/types.js';

const review: Review = {
    score: 4.5,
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
    status: 'ready', snapshot: null, review: null, error: null, stale: false, problem: '', progress: null, totalUsage: null, timeline: [], changes: null, asked: [], padUrl: null,
};
const mk = (p: Partial<PanelState> = {}): PanelState => ({...base, ...p});
const root = () => document.createElement('div');
const noop = () => {};
type Handlers = Partial<Jump> & {onAnalyze?(): void; onOpenOptions?(): void; onOpenHistory?(): void; onShowAsk?(): void};

/**
Renders the Review tab into `root`; rendering into the same root again is a state push.
*/
function render(container: HTMLElement, state: PanelState, handlers: Handlers = {}) {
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
}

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
    seq, reviewedAt, score, band: bandFor(score), durationMs, issues: [], questions: [], change,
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
        entry(4, 4, review.reviewedAt - 120_000, '1 fixed, 1 new'),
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
        const r = root();
        render(r, mk({review}));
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

    it('still renders a persisted review that only has scoreRationale', () => {
        const r = root();
        const {summary: _, ...old} = review;
        render(r, mk({review: {...old, scoreRationale: 'Old `free` text.'}}));
        expect(r.querySelector('p.rationale')!.textContent).toBe('Old free text.');
        expect(r.querySelector('dl.points')).toBeNull();
    });

    it('heads the card with the verdict word, #n, time and duration, and N NEW / N FIXED chips', () => {
        const r = root();
        render(r, fifth());
        const head = r.querySelector('.rev-head')!;
        expect(head.querySelector('.verdict')!.textContent).toBe('Solid');
        expect(head.querySelector('.verdict')!.className).toBe('verdict solid');
        expect(head.querySelector('.rev-meta')!.textContent).toMatch(/^#5 · \d{1,2}:\d{2}.* · took 8s$/u);
        expect([...head.querySelectorAll(':scope .chg .st')].map(c => c.textContent)).toEqual(['1 NEW', '1 FIXED']);
    });

    it('a first review has #1, no chips and no NEW/SAME tags', () => {
        const r = root();
        render(r, mk({review, timeline: [entry(1, 4.5, review.reviewedAt, 'first review · 4 issues')]}));
        expect(r.querySelector(':scope .rev-meta b')!.textContent).toBe('#1');
        expect(r.querySelector('.chg')).toBeNull();
        expect(r.querySelector(':scope .issue .st')).toBeNull();
        expect(r.querySelector('details.issue-group.fixed')).toBeNull();
    });

    it('band words follow the score', () => {
        const r = root();
        const word = (score: number) => {
            render(r, mk({review: {...review, score}}));
            return r.querySelector('.verdict')!.textContent;
        };

        expect([1, 2, 2.5, 3.5, 4, 4.5, 5, 6].map(s => word(s))).toEqual(['Weak', 'Weak', 'Mixed', 'Mixed', 'Solid', 'Solid', 'Strong', 'Strong']);
    });

    it('carries no model, tokens or usage line (those live in Setup)', () => {
        const r = root();
        render(r, mk({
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
        const r = root();
        render(r, mk({review}));
        const groups = [...r.querySelectorAll<HTMLDetailsElement>('details.issue-group')];
        expect(groups.map(g => g.querySelector(':scope > summary h3')!.textContent)).toEqual(['Integrity', 'Error', 'Warning', 'Info']);
        expect(groups.map(g => g.querySelector(':scope > summary .n')!.textContent)).toEqual(['1', '1', '1', '1']);
        expect(groups.every(g => g.open)).toBe(true);
        const error = groups[1].querySelector('.issue')!;
        expect(error.querySelector('.line')!.textContent).toBe('—');
        expect(error.querySelector('.chip')!.textContent).toBe('bug');
        expect(groups[2].querySelector('.issue')!.textContent).toContain('L7');
        expect(groups[0].querySelector('.issue')!.textContent).toContain('looks pasted');
    });

    it('notes "no errors or warnings" on the Info group when there are none', () => {
        const r = root();
        render(r, mk({review: {...review, issues: [review.issues[0], review.issues[3]]}}));
        expect(r.querySelector(':scope details.issue-group.info .none')!.textContent).toBe('no errors or warnings');
        render(r, mk({review}));
        expect(r.querySelector('.none')).toBeNull();
    });

    it('drops the category chip when it repeats the group name', () => {
        const r = root();
        render(r, mk({review}));
        expect(r.querySelector(':scope .issue-group.integrity .chip')).toBeNull();
        expect(r.querySelector(':scope .issue-group.warning .chip')!.textContent).toBe('smell');
    });

    it('classes rows by kind: integrity rows are integrity, not their severity', () => {
        const r = root();
        render(r, mk({review}));
        const rows = [...r.querySelectorAll('.issue')];
        expect(rows.map(row => row.className)).toEqual(['issue sev-integrity', 'issue sev-error', 'issue sev-warning', 'issue sev-info']);
    });

    it('keeps a group the user collapsed collapsed across state pushes, for the same and the next review', async () => {
        const r = root();
        const group = (key: string) => r.querySelector<HTMLDetailsElement>(`details.issue-group.${key}`)!;
        render(r, mk({review}));
        await act(async () => {
            group('info').querySelector('summary')!.click();
            await new Promise(resolve => {
                setTimeout(resolve, 0);
            }); // The toggle event is queued
        });
        expect(group('info').open).toBe(false);
        render(r, mk({
            review,
            stale: true,
            snapshot: {
                code: 'y', language: 'py', versionId: 4, capturedAt: 1,
            },
        }));
        expect(group('info').open).toBe(false);
        expect(group('error').open).toBe(true);
        render(r, mk({review: {...review, reviewedAt: review.reviewedAt + 1}}));
        expect(group('info').open).toBe(false);
        // A review without info issues drops the group; it comes back collapsed.
        render(r, mk({review: {...review, reviewedAt: review.reviewedAt + 2, issues: [review.issues[1]]}}));
        expect(r.querySelector('details.issue-group.info')).toBeNull();
        render(r, mk({review: {...review, reviewedAt: review.reviewedAt + 3}}));
        expect(group('info').open).toBe(false);
        expect(group('warning').open).toBe(true);
    });

    it('has no questions (they are on the Ask tab)', () => {
        const r = root();
        render(r, mk({review}));
        expect(r.textContent).not.toContain('Why a map?');
    });

    it('renders model output as text, not HTML', () => {
        const r = root();
        const bad = '<img src=x onerror=alert(1)>';
        render(r, mk({review: {...review, summary: {...review.summary!, overall: bad, strengths: bad}, issues: [{...review.issues[0], message: bad}]}}));
        expect(r.querySelector('img')).toBeNull();
        expect(r.textContent).toContain(bad);
    });

    it('renders backtick spans as <code> without HTML parsing', () => {
        const r = root();
        render(r, mk({
            review: {
                ...review,
                summary: {
                    overall: 'Uses `a<b>` well', strengths: 's', weaknesses: 'w', complexity: 'c',
                },
                issues: [{...review.issues[0], message: 'Mutable default `history=[]` and `x`'}],
            },
        }));
        expect([...r.querySelectorAll('code')].map(c => c.textContent)).toEqual(['a<b>', 'history=[]', 'x']);
        expect(r.querySelector('.msg')!.textContent).toBe('Mutable default history=[] and x style');
    });

    it('is idempotent', () => {
        const r = root();
        render(r, fifth());
        const first = r.innerHTML;
        render(r, fifth());
        expect(r.innerHTML).toBe(first);
    });
});

describe('NEW / SAME / FIXED', () => {
    it('tags each issue NEW or SAME after the chip', () => {
        const r = root();
        render(r, fifth());
        const tagOf = (message: string) => [...r.querySelectorAll('.issue')].find(row => row.textContent.includes(message))!.querySelector('.st')!.textContent;
        expect(tagOf('naming')).toBe('SAME');
        expect(tagOf('off by one')).toBe('SAME');
        expect(tagOf('long fn')).toBe('NEW');
        expect(tagOf('looks pasted')).toBe('SAME');
    });

    it('lists the issues fixed since the previous review, struck through, tagged FIXED, neither hoverable nor clickable', () => {
        const r = root();
        const calls: unknown[] = [];
        render(r, fifth(), {
            onReveal(a, b) {
                calls.push(['reveal', a, b]);
            },
            onHover(source, lines) {
                calls.push(['hover', source, lines]);
            },
        });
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
        expect(calls).toEqual([]);
        // The fixed group comes after the current issues.
        expect([...r.querySelectorAll('details.issue-group')].at(-1)).toBe(group);
    });
});

describe('earlier timeline', () => {
    it('lists earlier reviews newest first: time, score in its band colour, ▲/▼/= and the change text', () => {
        const r = root();
        render(r, fifth());
        const section = r.querySelector('section.earlier')!;
        expect(section.querySelector('h2')!.textContent).toBe('Earlier 4');
        const rows = [...section.querySelectorAll(':scope .rail li')];
        expect(rows.map(li => [li.querySelector('.s')!.textContent, li.querySelector('.s')!.className, li.querySelector('.d')!.textContent, li.querySelector('.c')!.textContent])).toEqual([
            ['4', 's solid', '▲', '1 fixed, 1 new'],
            ['3', 's mixed', '=', 'no issue changes'],
            ['3', 's mixed', '▲', '1 fixed'],
            ['2', 's weak', '·', 'first review · 3 issues'],
        ]);
        expect(rows[0].querySelector('.t')!.textContent).toMatch(/\d{1,2}:\d{2}/u);
    });

    it('shows a ▼ for a drop', () => {
        const r = root();
        const state = fifth();
        state.timeline[3] = {...state.timeline[3], score: 2.5, band: 'mixed'};
        render(r, state);
        expect(r.querySelector(':scope .rail li .d')!.textContent).toBe('▼');
        expect(r.querySelector(':scope .rail li .d')!.className).toBe('d down');
    });

    it('ends with a link to the whole session in History', () => {
        const r = root();
        let opened = 0;
        render(r, fifth(), {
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
        const r = root();
        render(r, mk({review, timeline: [entry(1, 4.5, review.reviewedAt, 'x')]}));
        expect(r.querySelector('section.earlier')).toBeNull();
    });
});

describe('count line', () => {
    const issue = (severity: Review['issues'][number]['severity'], category: Review['issues'][number]['category'] = 'bug') => ({
        line: 1, endLine: null, severity, category, message: 'm',
    });

    it('counts severities, then integrity, then questions', () => {
        const r = root();
        render(r, mk({
            review: {
                ...review,
                issues: [issue('error'), issue('error'), issue('error'), issue('warning'), issue('info'), issue('info'), issue('warning', 'integrity')],
                questions: [...review.questions, ...review.questions],
            },
        }));
        expect(r.querySelector('.counts')!.textContent).toBe('3 errors · 1 warning · 2 info · 1 integrity · 2 questions');
        render(r, mk({review: {...review, issues: [], questions: []}}));
        expect(r.querySelector('.counts')!.textContent).toBe('No issues found');
    });

    it('issue counts jump to their section in the panel and open it; the question count opens the Ask tab', () => {
        const r = root();
        document.body.replaceChildren(r);
        const scrolled: Element[] = [];
        const original = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (this: Element) {
            scrolled.push(this);
        };

        let asks = 0;
        try {
            render(r, mk({review}), {
                onShowAsk() {
                    asks++;
                },
            });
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
    it('shows the status messages for no pad, no editor and an empty pad', () => {
        const r = root();
        render(r, mk({status: 'empty'}));
        expect(r.textContent).toContain('The pad is empty.');
        render(r, mk({status: 'no-pad'}));
        expect(r.textContent).toContain('Open a Rustpad pad in this tab to start.');
        expect(r.querySelector(':scope .status-text + .hint')!.textContent).toContain('Pad already open? Reload the tab.');
        render(r, mk({status: 'no-editor'}));
        expect(r.textContent).toContain('Couldn\'t find the Rustpad editor on this page');
    });

    it('before the first review: a prompt and the outline of the timeline to come', () => {
        const r = root();
        render(r, mk({
            snapshot: {
                code: 'x', language: 'py', versionId: 1, capturedAt: 0,
            },
        }));
        expect(r.textContent).toContain('No review yet.');
        expect(r.querySelector('.ghostline')!.textContent).toContain('Your review timeline will appear here');
    });

    it('a first run shows "Reviewing N lines…" pointing at the bar above', () => {
        const r = root();
        const snapshot = (code: string) => ({
            code, language: 'py', versionId: 1, capturedAt: 0,
        });
        render(r, mk({status: 'analyzing', snapshot: snapshot('a\nb\nc'), progress}));
        expect(r.querySelector('.first-run')!.textContent).toBe('Reviewing 3 lines… progress is in the bar above.');
        render(r, mk({status: 'analyzing', snapshot: snapshot('a'), progress}));
        expect(r.querySelector('.first-run')!.textContent).toBe('Reviewing 1 line… progress is in the bar above.');
    });

    it('the Review tab never holds the progress bar', () => {
        const r = root();
        render(r, mk({status: 'analyzing', review, progress}));
        expect(r.querySelector('ol.progress')).toBeNull();
    });
});

describe('alerts, re-review and code changed', () => {
    const kinds = {
        'no-key': ['No API key set', ['Open options', 'Retry']],
        auth: ['API key rejected', ['Open options', 'Retry']],
        'bad-model': ['Model settings not accepted', ['Open options', 'Retry']],
        'rate-limit': ['Provider rate limit reached', ['Retry']],
        network: ['Couldn\'t reach the provider', ['Retry']],
        incomplete: ['The review was cut off', ['Retry']],
        'bad-output': ['The model returned an unusable review', ['Retry']],
        refusal: ['The model declined to review', []],
        'too-large': ['Code too long to review', []],
    } as const;

    it('renders an alert with a headline per kind, the provider text and its actions', () => {
        for (const [kind, [headline, actions]] of Object.entries(kinds)) {
            const r = root();
            render(r, mk({status: 'error', error: {kind: kind as keyof typeof kinds, message: 'provider says no'}}), {onAnalyze() {}, onOpenOptions() {}});
            const alert = r.querySelector('.alert')!;
            expect(alert.querySelector('.alert-title')!.textContent).toBe(headline);
            expect(alert.querySelector('.alert-detail')!.textContent).toBe('provider says no');
            expect([...alert.querySelectorAll('button')].map(b => b.textContent)).toEqual(actions);
            render(r, mk({status: 'error', error: {kind: kind as keyof typeof kinds, message: `${headline}. Do something.`}}));
            const detail = r.querySelector(':scope .alert-detail');
            expect(detail === null ? null : detail.textContent).toBe(kind === 'no-key' ? 'Reviews need an API key. It stays in this browser and is sent only to the provider.' : null);
        }
    });

    it('Open options and Retry call their handlers', () => {
        const r = root();
        const calls: string[] = [];
        const options = {
            onAnalyze() {
                calls.push('analyze');
            },
            onOpenOptions() {
                calls.push('options');
            },
        };
        render(r, mk({status: 'error', error: {kind: 'no-key', message: 'm'}}), options);
        for (const b of r.querySelectorAll<HTMLButtonElement>(':scope .alert button')) {
            b.click();
        }

        render(r, mk({status: 'error', error: {kind: 'network', message: 'm'}}), options);
        r.querySelector<HTMLButtonElement>(':scope .alert button')!.click();
        expect(calls).toEqual(['options', 'analyze', 'analyze']);
    });

    it('a failure keeps the previous review visible and dimmed, below the alert', () => {
        const r = root();
        render(r, mk({status: 'error', review, error: {kind: 'network', message: 'Network down'}}));
        expect(r.querySelector(':scope .alert .alert-note')!.textContent).toMatch(/^Showing the previous review \(#1, from .*\) below, dimmed\.$/u);
        expect(r.querySelector('.rev')!.classList.contains('dimmed')).toBe(true);
        expect(r.firstElementChild!.className).toBe('alert');
        render(r, mk({status: 'error', error: {kind: 'network', message: 'm'}}));
        expect(r.querySelector('.alert-note')).toBeNull();
    });

    it('a re-review over a shown review: a "#6 reviewing" card, then the old review dimmed under "Still showing #5 until #6 lands"', () => {
        const r = root();
        const state = {
            ...fifth(),
            status: 'analyzing' as const,
            stale: true,
            autoUpdating: true,
            progress,
            snapshot: {
                code: 'x', language: 'py', versionId: 9, capturedAt: review.reviewedAt + 120_000,
            },
        };
        render(r, state);
        const pend = r.firstElementChild!;
        expect(pend.className).toBe('pend');
        expect(pend.querySelector('b')!.textContent).toBe('#6 reviewing');
        expect(pend.textContent).toMatch(/· code changed \d{1,2}:\d{2}/u);
        expect(pend.querySelector('.pend-note')!.textContent).toBe('Updating automatically… progress is in the bar above.');
        const card = r.querySelector('.rev')!;
        expect(card.classList.contains('dimmed')).toBe(true);
        expect(card.querySelector('.hold')!.textContent).toBe('Still showing #5 until #6 lands');
        // A manual re-run (auto off) says so.
        render(r, {...state, autoUpdating: false});
        expect(r.querySelector('.pend-note')!.textContent).toBe('Analyze was clicked… progress is in the bar above.');
        expect(r.querySelector('.stale')).toBeNull();
    });

    it('rows of a dimmed review still hover and reveal', () => {
        const r = root();
        const calls: Array<[number, number]> = [];
        render(r, {...fifth(), status: 'analyzing', progress}, {
            onReveal(a, b) {
                calls.push([a, b]);
            },
        });
        r.querySelector<HTMLElement>('.issue[role=button]')!.click();
        expect(calls).toEqual([[9, 9]]);
    });

    it('code changed with auto-analyze off: a banner with Re-analyze; the review below is dimmed', () => {
        const snapshot = {
            code: '', language: 'js', versionId: 5, capturedAt: 0,
        };
        const r = root();
        let analyzed = 0;
        const options = {
            onAnalyze() {
                analyzed++;
            },
        };
        render(r, {...fifth(), snapshot, stale: true}, options);
        const banner = r.querySelector('.stale')!;
        expect(banner.querySelector('b')!.textContent).toBe('Code changed since #5');
        expect(banner.querySelector('.pend-note')!.textContent).toMatch(/^\d{1,2}:\d{2}.* · Auto-analyze is off\. #5 below may be out of date\.$/u);
        const button = banner.querySelector<HTMLButtonElement>('button')!;
        expect(button.textContent).toBe('Re-analyze');
        button.click();
        expect(analyzed).toBe(1);
        expect(r.querySelector('.rev')!.classList.contains('dimmed')).toBe(true);
        render(r, {...fifth(), snapshot}, options);
        expect(r.querySelector('.stale')).toBeNull();
        expect(r.querySelector('.rev')!.classList.contains('dimmed')).toBe(false);
    });

    it('with Auto-analyze updating, the code-changed banner is a passive note with no button', () => {
        const snapshot = {
            code: 'x', language: 'js', versionId: 5, capturedAt: 0,
        };
        const r = root();
        render(r, mk({
            review, snapshot, stale: true, autoUpdating: true,
        }), {onAnalyze() {}});
        const banner = r.querySelector('.stale')!;
        expect(banner.querySelector('.pend-note')!.textContent).toMatch(/ · Updating automatically…$/u);
        expect(banner.querySelector('button')).toBeNull();
        // Auto on but backed off after a failure (autoUpdating false): the manual prompt comes back
        render(r, mk({
            review, snapshot, stale: true, autoUpdating: false,
        }), {onAnalyze() {}});
        expect(r.querySelector(':scope .stale button')!.textContent).toBe('Re-analyze');
    });

    it('shows no code-changed banner without a review or when the code is current', () => {
        const snapshot = {
            code: '', language: 'js', versionId: 5, capturedAt: 0,
        };
        const r = root();
        render(r, mk({review, snapshot, stale: false}));
        expect(r.textContent).not.toContain('Code changed');
        render(r, mk({snapshot, stale: true}));
        expect(r.textContent).not.toContain('Code changed');
    });
});

describe('click to jump', () => {
    const withIssues = (...issues: Review['issues']) => mk({review: {...review, issues}});
    const issue = (over: Partial<Review['issues'][number]>): Review['issues'][number] => ({
        line: 9, endLine: 11, severity: 'info', category: 'style', message: 'x', ...over,
    });

    it('click calls onReveal(line, endLine)', () => {
        const r = root();
        const calls: Array<[number, number]> = [];
        render(r, withIssues(issue({})), {
            onReveal(a, b) {
                calls.push([a, b]);
            },
        });
        const row = r.querySelector<HTMLElement>('.issue')!;
        expect(row.getAttribute('role')).toBe('button');
        expect(row.tabIndex).toBe(0);
        row.click();
        expect(calls).toEqual([[9, 11]]);
        expect(r.querySelector(':scope .rev .hint')!.textContent).toBe('Hover a row to highlight it in the pad; click to jump there.');
    });

    it('Enter works and endLine defaults to line', () => {
        const r = root();
        const calls: Array<[number, number]> = [];
        render(r, withIssues(issue({endLine: null})), {
            onReveal(a, b) {
                calls.push([a, b]);
            },
        });
        r.querySelector('.issue')!.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
        expect(calls).toEqual([[9, 9]]);
    });

    it('Space works too and does not scroll the panel', () => {
        const r = root();
        const calls: Array<[number, number]> = [];
        render(r, withIssues(issue({})), {
            onReveal(a, b) {
                calls.push([a, b]);
            },
        });
        const event = new KeyboardEvent('keydown', {key: ' ', bubbles: true, cancelable: true});
        r.querySelector('.issue')!.dispatchEvent(event);
        expect(calls).toEqual([[9, 11]]);
        expect(event.defaultPrevented).toBe(true);
        const other = new KeyboardEvent('keydown', {key: 'a', bubbles: true, cancelable: true});
        r.querySelector('.issue')!.dispatchEvent(other);
        expect(calls).toHaveLength(1);
        expect(other.defaultPrevented).toBe(false);
    });

    it('rows of a review without reviewedCode (persisted before highlights) are not clickable', () => {
        const r = root();
        const calls: Array<[number, number]> = [];
        const {reviewedCode: _dropped, ...legacy} = {...review, issues: [issue({})]};
        render(r, mk({review: legacy as unknown as Review}), {
            onReveal(a, b) {
                calls.push([a, b]);
            },
        });
        const row = r.querySelector<HTMLElement>('.issue')!;
        expect(row.getAttribute('role')).toBeNull();
        expect(row.hasAttribute('tabindex')).toBe(false);
        row.click();
        row.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
        expect(calls).toEqual([]);
        expect(r.querySelector(':scope .rev .hint')).toBeNull();
    });

    it('clickable rows say what a click does', () => {
        const r = root();
        render(r, withIssues(issue({}), issue({endLine: null})), {onReveal() {}});
        expect([...r.querySelectorAll('.issue')].map(row => row.getAttribute('title'))).toEqual(['Show L9–11 in editor', 'Show L9 in editor']);
    });

    it('rows without a line are not clickable', () => {
        const r = root();
        const calls: Array<[number, number]> = [];
        render(r, withIssues(issue({line: null, endLine: null})), {
            onReveal(a, b) {
                calls.push([a, b]);
            },
        });
        const row = r.querySelector<HTMLElement>('.issue')!;
        expect(row.getAttribute('role')).toBeNull();
        expect(row.hasAttribute('tabindex')).toBe(false);
        row.click();
        expect(calls).toEqual([]);
    });

    describe('hover to highlight', () => {
        const track = () => {
            const calls: Array<[string, {start: number; end: number} | null]> = [];
            return {
                calls,
                options: {
                    onReveal() {},
                    onHover(source: 'pointer' | 'focus', lines: {start: number; end: number} | null) {
                        calls.push([source, lines]);
                    },
                },
            };
        };

        it('pointer enter/leave on an issue row reports its lines, then null', () => {
            const r = root();
            const t = track();
            render(r, withIssues(issue({})), t.options);
            const row = r.querySelector<HTMLElement>('.issue')!;
            row.dispatchEvent(new MouseEvent('mouseenter'));
            row.dispatchEvent(new MouseEvent('mouseleave'));
            expect(t.calls).toEqual([['pointer', {start: 9, end: 11}], ['pointer', null]]);
        });

        it('keyboard focus and blur on an issue row report too', () => {
            const r = root();
            document.body.append(r);
            const t = track();
            render(r, withIssues(issue({endLine: null})), t.options);
            const row = r.querySelector<HTMLElement>('.issue')!;
            row.focus();
            row.blur();
            expect(t.calls).toEqual([['focus', {start: 9, end: 9}], ['focus', null]]);
            r.remove();
        });

        it('rows without a line, or of a review without reviewedCode, report nothing', () => {
            const r = root();
            const t = track();
            render(r, withIssues(issue({line: null, endLine: null})), t.options);
            r.querySelector('.issue')!.dispatchEvent(new MouseEvent('mouseenter'));
            const {reviewedCode: _dropped, ...legacy} = {...review, issues: [issue({})]};
            render(r, mk({review: legacy as unknown as Review}), t.options);
            r.querySelector('.issue')!.dispatchEvent(new MouseEvent('mouseenter'));
            expect(t.calls).toEqual([]);
        });

        it('a state push while the pointer is over a row keeps the row and its highlight', () => {
            const r = root();
            const t = track();
            const state = withIssues(issue({}));
            render(r, state, t.options);
            const row = r.querySelector<HTMLElement>('.issue[role=button]')!;
            row.dispatchEvent(new MouseEvent('mouseenter'));
            render(r, {
                ...state,
                stale: true,
                snapshot: {
                    code: 'x y', language: 'py', versionId: 9, capturedAt: 1,
                },
            }, t.options);
            render(r, {
                ...state,
                stale: true,
                snapshot: {
                    code: 'x y z', language: 'py', versionId: 10, capturedAt: 3,
                },
            }, t.options);
            expect(r.querySelector('.issue[role=button]')).toBe(row);
            expect(r.contains(row)).toBe(true);
            expect(t.calls).toEqual([['pointer', {start: 9, end: 11}]]);
        });

        it('hover alone never reveals (no scroll)', () => {
            const r = root();
            const reveals: unknown[] = [];
            render(r, withIssues(issue({})), {
                onReveal(a, b) {
                    reveals.push([a, b]);
                },
                onHover() {},
            });
            const row = r.querySelector<HTMLElement>('.issue')!;
            row.dispatchEvent(new MouseEvent('mouseenter'));
            row.dispatchEvent(new MouseEvent('mouseleave'));
            expect(reveals).toEqual([]);
        });
    });
});

describe('announcement', () => {
    it('announces a finished review and a failure, nothing otherwise', () => {
        expect(announcement(mk({review}))).toBe('Review ready: 4.5 / 6, Solid. 1 error · 1 warning · 1 info · 1 integrity · 1 question');
        expect(announcement(mk({status: 'error', error: {kind: 'network', message: 'm'}}))).toBe('Review failed: Couldn\'t reach the provider');
        expect(announcement(mk({status: 'analyzing', review}))).toBe('');
        expect(announcement(mk({review, stale: true}))).toBe('');
        expect(announcement(mk())).toBe('');
    });
});
