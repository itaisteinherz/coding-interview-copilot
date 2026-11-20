import {describe, expect, it} from 'vitest';
import {
    announcement,
    render,
    renderStepper,
    syncControls,
    tickElapsed,
} from '../src/sidepanel/render.js';
import type {PanelState, Review} from '../src/shared/types.js';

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

describe('render usage line', () => {
    const usage = {
        input: 2310, cached: 1792, output: 3104, reasoning: 2600,
    };
    const line = (r: HTMLElement) => r.querySelector('.usage')?.textContent;
    const tip = (r: HTMLElement) => r.querySelector('.usage')?.getAttribute('title');
    it('shows compact token counts with non-emoji glyphs and the full wording in a tooltip', () => {
        const r = root();
        render(r, mk({review: {...review, usage}, totalUsage: usage}));
        expect(line(r)).toBe('↑2.3k ↺1.8k · ↓3.1k ∴2.6k');
        expect(tip(r)).toBe('Tokens: 2,310 in (1,792 cached) · 3,104 out (2,600 reasoning)');
    });
    it('omits zero cached and reasoning parts and keeps small numbers exact', () => {
        const r = root();
        const z = {
            input: 10, cached: 0, output: 20, reasoning: 0,
        };
        render(r, mk({review: {...review, usage: z}, totalUsage: z}));
        expect(line(r)).toBe('↑10 · ↓20');
        expect(tip(r)).toBe('Tokens: 10 in · 20 out');
    });
    it('appends the session total when it covers more than this review', () => {
        const r = root();
        render(r, mk({
            review: {...review, usage}, totalUsage: {
                input: 12_940, cached: 0, output: 1_218_220, reasoning: 0,
            },
        }));
        expect(line(r)).toBe('↑2.3k ↺1.8k · ↓3.1k ∴2.6k · Σ ↑12.9k ↓1.2M');
        expect(tip(r)).toBe('Tokens: 2,310 in (1,792 cached) · 3,104 out (2,600 reasoning) · Session: 12,940 in · 1,218,220 out');
    });
    it('has no usage line without review.usage', () => {
        const r = root();
        render(r, mk({review, totalUsage: usage}));
        expect(line(r)).toBeUndefined();
    });
});

describe('render', () => {
    it('shows the summary as a bulleted list with bold labels', () => {
        const r = root();
        render(r, mk({review}));
        const items = [...r.querySelectorAll(':scope ul.verdict > li')];
        expect(items.map(li => li.querySelector('strong')!.textContent)).toEqual(['Overall:', 'Strengths:', 'Issues:', 'Complexity:']);
        expect(items.map(li => li.textContent)).toEqual([
            'Overall: Solid but untested.',
            'Strengths: Clear Counter use.',
            'Issues: No tests.',
            'Complexity: O(n log k) time, O(n) space.',
        ]);
        expect(items[1].querySelector('code')!.textContent).toBe('Counter');
        expect(r.querySelector('.rationale')).toBeNull();
    });

    it('still renders a persisted review that only has scoreRationale', () => {
        const r = root();
        const {summary: _, ...old} = review;
        render(r, mk({review: {...old, scoreRationale: 'Old `free` text.'}}));
        expect(r.querySelector('p.rationale')!.textContent).toBe('Old free text.');
        expect(r.querySelector('ul.verdict')).toBeNull();
    });

    it('shows score and summary', () => {
        const r = root();
        render(r, mk({review}));
        expect(r.textContent).toContain('4.5 / 6');
        expect(r.textContent).toContain('Solid but untested.');
        render(r, mk({review: {...review, score: 4}}));
        expect(r.textContent).toContain('4 / 6');
    });

    it('labels the review with the short model name and time; the full id and version are in the tooltip', () => {
        const r = root();
        render(r, mk({review: {...review, servedBy: 'deepseek-ai/DeepSeek-V4.1-Flash'}}));
        const meta = r.querySelector('.meta:not(.usage)')!;
        expect(meta.textContent).toMatch(/^DeepSeek-V4\.1-Flash · \d/u);
        expect(meta.textContent).not.toContain('v3');
        expect(meta.getAttribute('title')).toBe('deepseek-ai/DeepSeek-V4.1-Flash · reviewed version v3');
    });

    it('groups issues in open, collapsible sections with counts: integrity first, then error, warning, info', () => {
        const r = root();
        render(r, mk({review}));
        const groups = [...r.querySelectorAll<HTMLDetailsElement>('details.issue-group')];
        expect(groups.map(g => g.querySelector(':scope > summary')!.textContent)).toEqual(['Integrity (1)', 'Error (1)', 'Warning (1)', 'Info (1)']);
        expect(groups.every(g => g.open)).toBe(true);
        const error = groups[1].querySelector('.issue')!;
        expect(error.querySelector('.line')!.textContent).toBe('—');
        expect(error.querySelector('.chip')!.textContent).toBe('bug');
        expect(groups[2].querySelector('.issue')!.textContent).toContain('L7');
        expect(groups[0].querySelector('.issue')!.textContent).toContain('looks pasted');
    });

    it('drops the category chip when it repeats the group name', () => {
        const r = root();
        render(r, mk({review}));
        expect(r.querySelector(':scope .issue-group.integrity .chip')).toBeNull();
        expect(r.querySelector(':scope .issue-group.warning .chip')!.textContent).toBe('smell');
    });

    it('classes rows by kind without the alert class: integrity rows are integrity, not their severity', () => {
        const r = root();
        render(r, mk({review}));
        const rows = [...r.querySelectorAll('.issue')];
        expect(rows.map(row => row.className)).toEqual(['issue sev-integrity', 'issue sev-error', 'issue sev-warning', 'issue sev-info']);
        expect(r.querySelector('.issue.error, .issue.warning, .issue.info, p.error')).toBeNull();
    });

    it('keeps a group the user collapsed collapsed when the same review is re-rendered', () => {
        const r = root();
        render(r, mk({review}));
        r.querySelector<HTMLDetailsElement>('details.issue-group.warning')!.open = false;
        render(r, mk({review, stale: true}));
        expect(r.querySelector<HTMLDetailsElement>('details.issue-group.warning')!.open).toBe(false);
        expect(r.querySelector<HTMLDetailsElement>('details.issue-group.error')!.open).toBe(true);
        render(r, mk({review: {...review, reviewedAt: review.reviewedAt + 1}}));
        expect(r.querySelector<HTMLDetailsElement>('details.issue-group.warning')!.open).toBe(true);
    });

    it('renders each question with its reason inline, no disclosure', () => {
        const r = root();
        render(r, mk({review}));
        const li = r.querySelector(':scope ul.questions > li')!;
        expect(li.querySelector('.q')!.textContent).toBe('Why a map?');
        expect(li.querySelector('details')).toBeNull();
        expect(li.querySelector('.why')!.textContent).toContain('Probes data structure choice');
    });

    it('shows issues before questions', () => {
        const r = root();
        render(r, mk({review}));
        const all = [...r.querySelectorAll('.issues, ul.questions')];
        expect(all.map(n => n.className)).toEqual(['issues', 'questions']);
    });

    it('shows stale badge only with review and snapshot', () => {
        const snapshot = {
            code: '', language: 'js', versionId: 5, capturedAt: 0,
        };
        const r = root();
        render(r, mk({review, snapshot, stale: true}));
        expect(r.querySelector('.stale')!.textContent).toContain('Code changed since this review.');
        expect(r.querySelector('.stale')!.textContent).not.toMatch(/v\d/u);
        render(r, mk({review, snapshot, stale: false}));
        expect(r.textContent).not.toContain('Code changed');
        render(r, mk({snapshot, stale: true}));
        expect(r.textContent).not.toContain('Code changed');
    });

    it('shows status messages', () => {
        const r = root();
        render(r, mk({status: 'empty'}));
        expect(r.textContent).toContain('The pad is empty.');
        render(r, mk({status: 'no-pad'}));
        expect(r.textContent).toContain('Open a Rustpad pad in this tab to start.');
        expect(r.querySelector(':scope .status + .hint')!.textContent).toContain('Pad already open? Reload the tab.');
        render(r, mk({status: 'no-editor'}));
        expect(r.textContent).toContain('Couldn\'t find the Rustpad editor on this page');
    });

    it('shows error above the previous review', () => {
        const r = root();
        render(r, mk({status: 'error', review, error: {kind: 'network', message: 'Network down'}}));
        const t = r.textContent;
        expect(t).toContain('Network down');
        expect(t.indexOf('Network down')).toBeLessThan(t.indexOf('4.5 / 6'));
    });

    it('renders model output as text, not HTML', () => {
        const r = root();
        const bad = '<img src=x onerror=alert(1)>';
        render(r, mk({review: {...review, summary: {...review.summary!, overall: bad, strengths: bad}, issues: [{...review.issues[0], message: bad}]}}));
        expect(r.querySelector('img')).toBeNull();
        expect(r.textContent).toContain(bad);
    });

    it('is idempotent', () => {
        const r = root();
        render(r, mk({review}));
        const first = r.innerHTML;
        render(r, mk({review}));
        expect(r.innerHTML).toBe(first);
    });
});

describe('syncControls', () => {
    const controls = () => {
        document.body.replaceChildren();
        const analyze = document.createElement('button');
        const problemBox = document.createElement('details');
        problemBox.open = true;
        const summary = document.createElement('summary');
        const problemLabel = document.createElement('span');
        summary.append(problemLabel);
        const problem = document.createElement('textarea');
        problemBox.append(summary, problem);
        document.body.append(analyze, problemBox);
        return {
            analyze, problem, problemBox, problemLabel,
        };
    };

    it('disables analyze while analyzing', () => {
        const c = controls();
        syncControls(c, mk({status: 'analyzing'}));
        expect(c.analyze.disabled).toBe(true);
        syncControls(c, mk());
        expect(c.analyze.disabled).toBe(false);
    });
    it('disables analyze when there is no pad or editor to read', () => {
        const c = controls();
        syncControls(c, mk({status: 'no-pad'}));
        expect(c.analyze.disabled).toBe(true);
        syncControls(c, mk({status: 'no-editor'}));
        expect(c.analyze.disabled).toBe(true);
        syncControls(c, mk({status: 'empty'}));
        expect(c.analyze.disabled).toBe(true);
        expect(c.analyze.title).toContain('empty');
        syncControls(c, mk({status: 'error'}));
        expect(c.analyze.disabled).toBe(false);
        expect(c.analyze.title).toBe('');
    });
    it('reads "Analyzing… Ns" (total elapsed) and is aria-busy while analyzing', () => {
        const c = controls();
        const progress = {
            phase: 'thinking' as const, reached: ['sending' as const], phaseStartedAt: 9000, startedAt: 1000,
        };
        syncControls(c, mk({status: 'analyzing', progress}), 15_500);
        expect(c.analyze.textContent).toBe('Analyzing… 14s');
        expect(c.analyze.getAttribute('aria-busy')).toBe('true');
        syncControls(c, mk({review}), 15_500);
        expect(c.analyze.textContent).toBe('Analyze');
        expect(c.analyze.getAttribute('aria-busy')).toBe('false');
    });
    it('summarises the problem statement and collapses it once, after the first review', () => {
        const c = controls();
        syncControls(c, mk());
        expect(c.problemLabel.textContent).toBe('Problem statement (optional)');
        syncControls(c, mk({problem: 'Implement an LRU cache'}));
        expect(c.problemLabel.textContent).toBe('Problem: Implement an LRU cache');
        expect(c.problemBox.open).toBe(true);
        syncControls(c, mk({problem: 'Implement an LRU cache', review}));
        expect(c.problemBox.open).toBe(false);
        c.problemBox.open = true;
        syncControls(c, mk({problem: 'Implement an LRU cache', review}));
        expect(c.problemBox.open).toBe(true);
        syncControls(c, mk({problem: 'Implement an LRU cache', review: {...review, reviewedAt: review.reviewedAt + 1}}));
        expect(c.problemBox.open).toBe(false);
    });
    it('does not collapse an empty problem statement and hides it without a pad', () => {
        const c = controls();
        syncControls(c, mk({review}));
        expect(c.problemBox.open).toBe(true);
        syncControls(c, mk({status: 'no-pad'}));
        expect(c.problemBox.hidden).toBe(true);
        syncControls(c, mk({status: 'no-editor'}));
        expect(c.problemBox.hidden).toBe(true);
        syncControls(c, mk());
        expect(c.problemBox.hidden).toBe(false);
    });
    it('sets problem unless focused', () => {
        const c = controls();
        syncControls(c, mk({problem: 'two sum'}));
        expect(c.problem.value).toBe('two sum');
        c.problem.focus();
        syncControls(c, mk({problem: 'other'}));
        expect(c.problem.value).toBe('two sum');
    });
    it('labels issue ranges', () => {
        const r = root();
        const issue = (endLine: number | null) => ({
            line: 9, endLine, severity: 'info' as const, category: 'style' as const, message: 'm',
        });
        render(r, mk({review: {...review, issues: [issue(11)]}}));
        expect(r.querySelector('.line')?.textContent).toBe('L9–11');
        render(r, mk({review: {...review, issues: [issue(null)]}}));
        expect(r.querySelector('.line')?.textContent).toBe('L9');
        const legacy = {
            line: 9, severity: 'info', category: 'style', message: 'm',
        } as any;
        render(r, mk({review: {...review, issues: [legacy]}}));
        expect(r.querySelector('.line')?.textContent).toBe('L9');
    });

    describe('progress stepper', () => {
        const prog = (phase: 'sending' | 'started' | 'thinking' | 'writing' | 'checking', reached: Array<'sending' | 'started' | 'thinking' | 'writing' | 'checking'>) =>
            mk({
                status: 'analyzing', progress: {
                    phase, reached, phaseStartedAt: 1000, startedAt: 500,
                },
            });

        const labels = (f: HTMLElement) => [...f.querySelectorAll(':scope > ol.progress > li')].map(li => [li.querySelector('.label')?.textContent, li.getAttribute('title')]);

        it('marks done, current and pending phases with short labels, full titles and elapsed seconds', () => {
            const f = root();
            renderStepper(f, prog('writing', ['sending', 'started', 'thinking', 'writing']), 4500);
            const items = [...f.querySelectorAll(':scope > ol.progress > li')];
            expect(items).toHaveLength(5);
            expect(items.map(li => li.className)).toEqual(['done', 'done', 'done', 'current', '']);
            expect(labels(f)).toEqual([
                ['Send', 'Sending code'], ['Start', 'Model started'], ['Think', 'Thinking'], ['Write', 'Writing review'], ['Check', 'Checking result'],
            ]);
            expect(items[3].querySelector(':scope > span.elapsed')?.textContent).toBe('3s');
            expect(f.querySelectorAll(':scope span.elapsed')).toHaveLength(1);
            expect(f.querySelector('ol.progress')?.getAttribute('aria-label')).toBe('Review progress');
        });

        it('marks unreached earlier phases as skipped', () => {
            const f = root();
            renderStepper(f, prog('writing', ['sending', 'started', 'writing']), 4500);
            expect([...f.querySelectorAll(':scope > ol.progress > li')].map(li => li.className)).toEqual(['done', 'done', 'skipped', 'current', '']);
        });

        it('the result never holds the stepper or an "Analyzing" status line', () => {
            const r = root();
            render(r, prog('thinking', ['sending', 'started', 'thinking']));
            expect(r.querySelector('ol.progress')).toBeNull();
            expect(r.textContent).not.toContain('Analyzing');
            render(r, mk({status: 'analyzing'}));
            expect(r.textContent).toBe('');
        });

        it('a first run (no review yet) shows a muted "Reviewing N lines…" line, without a time estimate', () => {
            const r = root();
            const snapshot = {
                code: 'a\nb\nc', language: 'py', versionId: 1, capturedAt: 0,
            };
            render(r, {...prog('sending', ['sending']), snapshot});
            expect(r.querySelector('.status')!.textContent).toBe('Reviewing 3 lines…');
            render(r, {...prog('sending', ['sending']), snapshot: {...snapshot, code: 'x'}});
            expect(r.querySelector('.status')!.textContent).toBe('Reviewing 1 line…');
            render(r, {...prog('sending', ['sending']), snapshot, review});
            expect(r.textContent).not.toContain('Reviewing');
        });

        it('a tick updates only the elapsed text and keeps every other node (open details, issue rows)', () => {
            const r = root();
            const f = root();
            const s = {...prog('thinking', ['sending', 'started', 'thinking']), review};
            render(r, s, {onReveal() {}});
            renderStepper(f, s, 2000);
            const details = r.querySelector('details')!;
            details.open = false;
            const list = f.querySelector('ol.progress')!;
            const elapsed = f.querySelector('.elapsed')!;
            const analyze = document.createElement('button');
            analyze.textContent = 'Analyzing… 1s';
            const before = [...r.querySelectorAll('*'), ...f.querySelectorAll('*')];
            expect(elapsed.textContent).toBe('1s');
            tickElapsed(f, s, 7500, analyze);
            expect(elapsed.textContent).toBe('6s');
            expect(analyze.textContent).toBe('Analyzing… 7s');
            expect(f.querySelector('.elapsed')).toBe(elapsed);
            expect(f.querySelector('ol.progress')).toBe(list);
            expect(details.open).toBe(false);
            expect([...r.querySelectorAll('*'), ...f.querySelectorAll('*')]).toEqual(before);
        });

        it('a tick without progress or a stepper changes nothing', () => {
            const f = root();
            renderStepper(f, mk({review}), 0);
            tickElapsed(f, mk({review}), 9000);
            tickElapsed(f, prog('sending', ['sending']), 9000);
            expect(f.innerHTML).toBe('');
        });

        it('is idempotent and empties once the analysis is over', () => {
            const f = root();
            const s = prog('sending', ['sending']);
            renderStepper(f, s, 2000);
            const first = f.innerHTML;
            renderStepper(f, s, 2000);
            expect(f.innerHTML).toBe(first);
            renderStepper(f, mk({review}), 2000);
            expect(f.childElementCount).toBe(0);
            renderStepper(f, mk({status: 'analyzing'}), 2000);
            expect(f.childElementCount).toBe(0);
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
        });

        it('clickable rows say what a click does', () => {
            const r = root();
            render(r, withIssues(issue({}), issue({endLine: null})), {onReveal() {}});
            expect([...r.querySelectorAll('.issue')].map(row => row.getAttribute('title'))).toEqual(['Show L9–11 in editor', 'Show L9 in editor']);
        });

        it('question line chips reveal their line through the same path', () => {
            const r = root();
            const calls: Array<[number, number]> = [];
            render(r, mk({review: {...review, questions: [{question: 'q', why: 'w', lines: [21, 8, 21]}]}}), {
                onReveal(a, b) {
                    calls.push([a, b]);
                },
            });
            const refs = [...r.querySelectorAll<HTMLButtonElement>(':scope ul.questions button.ref')];
            expect(refs.map(b => b.textContent)).toEqual(['L8', 'L21']);
            expect(refs[0].title).toBe('Show L8 in editor');
            refs[1].click();
            expect(calls).toEqual([[21, 21]]);
        });

        it('question line chips are plain text without reviewedCode, and absent without lines', () => {
            const r = root();
            const {reviewedCode: _dropped, ...legacy} = review;
            render(r, mk({review: legacy as unknown as Review}), {onReveal() {}});
            expect(r.querySelector(':scope ul.questions button.ref')).toBeNull();
            expect(r.querySelector(':scope ul.questions .ref')!.textContent).toBe('L2');
            render(r, mk({review: {...review, questions: [{question: 'q', why: 'w', lines: []}]}}), {onReveal() {}});
            expect(r.querySelector(':scope ul.questions .ref')).toBeNull();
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

            it('question line chips report their line', () => {
                const r = root();
                const t = track();
                render(r, mk({review: {...review, questions: [{question: 'q', why: 'w', lines: [8]}]}}), t.options);
                const chip = r.querySelector<HTMLButtonElement>(':scope ul.questions button.ref')!;
                chip.dispatchEvent(new MouseEvent('mouseenter'));
                chip.dispatchEvent(new MouseEvent('mouseleave'));
                expect(t.calls).toEqual([['pointer', {start: 8, end: 8}], ['pointer', null]]);
            });

            it('rows without a line, or of a review without reviewedCode, report nothing', () => {
                const r = root();
                const t = track();
                render(r, withIssues(issue({line: null, endLine: null})), t.options);
                r.querySelector('.issue')!.dispatchEvent(new MouseEvent('mouseenter'));
                const {reviewedCode: _dropped, ...legacy} = {...review, issues: [issue({})]};
                render(r, mk({review: legacy as unknown as Review}), t.options);
                r.querySelector('.issue')!.dispatchEvent(new MouseEvent('mouseenter'));
                r.querySelector('.ref')!.dispatchEvent(new MouseEvent('mouseenter'));
                expect(t.calls).toEqual([]);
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
    });
});

describe('score, summary and code spans', () => {
    it('shows the score with a band word', () => {
        const r = root();
        const band = (score: number) => {
            render(r, mk({review: {...review, score}}));
            return [r.querySelector('.score')!.textContent, r.querySelector('.band')!.textContent, r.querySelector('.band')!.className];
        };

        expect(band(1)).toEqual(['1 / 6', 'Weak', 'band weak']);
        expect(band(2)).toEqual(['2 / 6', 'Weak', 'band weak']);
        expect(band(2.5)).toEqual(['2.5 / 6', 'Mixed', 'band mixed']);
        expect(band(3.5)).toEqual(['3.5 / 6', 'Mixed', 'band mixed']);
        expect(band(4)).toEqual(['4 / 6', 'Solid', 'band solid']);
        expect(band(4.5)).toEqual(['4.5 / 6', 'Solid', 'band solid']);
        expect(band(5)).toEqual(['5 / 6', 'Strong', 'band strong']);
        expect(band(6)).toEqual(['6 / 6', 'Strong', 'band strong']);
    });

    it('puts a summary line with counts under the score', () => {
        const r = root();
        const issue = (severity: Review['issues'][number]['severity'], category: Review['issues'][number]['category'] = 'bug') => ({
            line: 1, endLine: null, severity, category, message: 'm',
        });
        render(r, mk({
            review: {
                ...review,
                issues: [issue('error'), issue('error'), issue('error'), issue('warning'), issue('info'), issue('info'), issue('warning', 'integrity')],
                questions: [...review.questions, ...review.questions],
            },
        }));
        const summary = r.querySelector('.summary')!;
        expect(summary.textContent).toBe('3 errors · 1 warning · 2 info · 1 integrity · 2 questions');
        expect(summary.previousElementSibling!.className).toBe('score-line');
        render(r, mk({review: {...review, issues: [], questions: []}}));
        expect(r.querySelector('.summary')!.textContent).toBe('No issues found');
    });

    it('summary counts jump to their section in the panel and open it', () => {
        const r = root();
        document.body.replaceChildren(r);
        const scrolled: Element[] = [];
        const original = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (this: Element) {
            scrolled.push(this);
        };

        try {
            render(r, mk({review}));
            const warning = r.querySelector<HTMLDetailsElement>('details.issue-group.warning')!;
            warning.open = false;
            const jumps = [...r.querySelectorAll<HTMLButtonElement>(':scope .summary button.jump')];
            expect(jumps.map(j => j.textContent)).toEqual(['1 error', '1 warning', '1 info', '1 integrity', '1 question']);
            jumps[1].click();
            expect(scrolled).toEqual([warning]);
            expect(warning.open).toBe(true);
            jumps[4].click();
            expect(scrolled[1]).toBe(r.querySelector('h2.questions-title'));
        } finally {
            Element.prototype.scrollIntoView = original;
        }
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
                questions: [{question: 'Why `dict`?', why: 'Checks `O(1)`', lines: []}],
            },
        }));
        expect([...r.querySelectorAll('code')].map(c => c.textContent)).toEqual(['a<b>', 'history=[]', 'x', 'dict', 'O(1)']);
        expect(r.querySelector(':scope ul.verdict li')!.textContent).toBe('Overall: Uses a<b> well');
        expect(r.querySelector('b')).toBeNull();
        expect(r.querySelector('.msg')!.textContent).toBe('Mutable default history=[] and x style');
    });
});

describe('alerts, stale banner and dimming', () => {
    const kinds = {
        'no-key': ['No API key set', 'Open options'],
        auth: ['API key rejected', 'Open options'],
        'bad-model': ['Model settings not accepted', 'Open options'],
        'rate-limit': ['Provider rate limit reached', 'Retry'],
        network: ['Couldn\'t reach the provider', 'Retry'],
        incomplete: ['The review was cut off', 'Retry'],
        'bad-output': ['The model returned an unusable review', 'Retry'],
        refusal: ['The model declined to review', null],
        'too-large': ['Code too long to review', null],
    } as const;

    it('renders a boxed alert with a headline per kind, the provider text and one action', () => {
        for (const [kind, [headline, action]] of Object.entries(kinds)) {
            const r = root();
            render(r, mk({status: 'error', error: {kind: kind as keyof typeof kinds, message: 'provider says no'}}), {onAnalyze() {}, onOpenOptions() {}});
            const alert = r.querySelector('.alert')!;
            expect(alert.querySelector('.alert-title')!.textContent).toBe(headline);
            expect(alert.querySelector('.alert-detail')!.textContent).toBe('provider says no');
            render(r, mk({status: 'error', error: {kind: kind as keyof typeof kinds, message: `${headline}. Do something.`}}));
            expect(r.querySelector(':scope .alert-detail')).toBeNull();
            expect([...alert.querySelectorAll('button')].map(b => b.textContent)).toEqual(action === null ? [] : [action]);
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
        r.querySelector<HTMLButtonElement>(':scope .alert button')!.click();
        render(r, mk({status: 'error', error: {kind: 'network', message: 'm'}}), options);
        r.querySelector<HTMLButtonElement>(':scope .alert button')!.click();
        expect(calls).toEqual(['options', 'analyze']);
    });

    it('says the review shown is the previous one, and dims it', () => {
        const r = root();
        render(r, mk({status: 'error', review, error: {kind: 'network', message: 'm'}}));
        expect(r.querySelector(':scope .alert .alert-note')!.textContent).toMatch(/^Showing the previous review/u);
        expect(r.querySelector('.review')!.classList.contains('dimmed')).toBe(true);
        render(r, mk({status: 'error', error: {kind: 'network', message: 'm'}}));
        expect(r.querySelector('.alert-note')).toBeNull();
    });

    it('with Auto-analyze updating, the stale banner is a passive note with no button', () => {
        const snapshot = {
            code: 'x', language: 'js', versionId: 5, capturedAt: 0,
        };
        const r = root();
        render(r, mk({
            review, snapshot, stale: true, autoUpdating: true,
        }), {onAnalyze() {}});
        const banner = r.querySelector('.stale')!;
        expect(banner.textContent).toBe('Code changed — updating automatically…');
        expect(banner.querySelector('button')).toBeNull();
        expect(r.querySelector('.review')!.classList.contains('dimmed')).toBe(true);
        render(r, mk({
            status: 'analyzing', review, snapshot, stale: true, autoUpdating: true, progress: {
                phase: 'sending', reached: ['sending'], phaseStartedAt: 0, startedAt: 0,
            },
        }), {onAnalyze() {}});
        expect(r.querySelector('.stale')!.textContent).toBe('Code changed — updating automatically…');
        expect(r.querySelector(':scope .stale button')).toBeNull();
        // Auto on but backed off after a failure (autoUpdating false): the manual prompt comes back
        render(r, mk({
            review, snapshot, stale: true, autoUpdating: false,
        }), {onAnalyze() {}});
        expect(r.querySelector(':scope .stale button')!.textContent).toBe('Re-analyze');
    });

    it('the stale banner has a Re-analyze button when idle, and the stale review is dimmed', () => {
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
        render(r, mk({review, snapshot, stale: true}), options);
        const button = r.querySelector<HTMLButtonElement>(':scope .stale button')!;
        expect(button.textContent).toBe('Re-analyze');
        button.click();
        expect(analyzed).toBe(1);
        expect(r.querySelector('.review')!.classList.contains('dimmed')).toBe(true);
        render(r, mk({
            status: 'analyzing', review, snapshot, stale: true, progress: {
                phase: 'sending', reached: ['sending'], phaseStartedAt: 0, startedAt: 0,
            },
        }), options);
        expect(r.querySelector(':scope .stale button')).toBeNull();
        expect(r.querySelector('.review')!.classList.contains('dimmed')).toBe(true);
        render(r, mk({review, snapshot}), options);
        expect(r.querySelector('.review')!.classList.contains('dimmed')).toBe(false);
    });

    it('dims a review while a new analysis runs over it', () => {
        const r = root();
        render(r, mk({
            status: 'analyzing', review, progress: {
                phase: 'sending', reached: ['sending'], phaseStartedAt: 0, startedAt: 0,
            },
        }));
        expect(r.querySelector('.review')!.classList.contains('dimmed')).toBe(true);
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
