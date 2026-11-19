import {describe, expect, it} from 'vitest';
import {
    render,
    renderStepper,
    syncControls,
    tickElapsed,
} from '../src/sidepanel/render.js';
import type {PanelState, Review} from '../src/shared/types.js';

const review: Review = {
    score: 4.5,
    scoreRationale: 'Solid but untested.',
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
    status: 'ready', snapshot: null, review: null, error: null, stale: false, problem: '', progress: null, totalUsage: null,
};
const mk = (p: Partial<PanelState> = {}): PanelState => ({...base, ...p});
const root = () => document.createElement('div');

describe('render usage line', () => {
    const usage = {
        input: 2310, cached: 1792, output: 3104, reasoning: 2600,
    };
    const line = (r: HTMLElement) => r.querySelector('.usage')?.textContent;
    const tip = (r: HTMLElement) => r.querySelector('.usage')?.getAttribute('title');
    it('shows compact token counts with glyphs and the full wording in a tooltip', () => {
        const r = root();
        render(r, mk({review: {...review, usage}, totalUsage: usage}));
        expect(line(r)).toBe('↑2.3k ♻1.8k · ↓3.1k 🧠2.6k');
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
        expect(line(r)).toBe('↑2.3k ♻1.8k · ↓3.1k 🧠2.6k · Σ ↑12.9k ↓1.2M');
        expect(tip(r)).toBe('Tokens: 2,310 in (1,792 cached) · 3,104 out (2,600 reasoning) · Session: 12,940 in · 1,218,220 out');
    });
    it('has no usage line without review.usage', () => {
        const r = root();
        render(r, mk({review, totalUsage: usage}));
        expect(line(r)).toBeUndefined();
    });
});

describe('render', () => {
    it('shows score and rationale', () => {
        const r = root();
        render(r, mk({review}));
        expect(r.textContent).toContain('4.5 / 6');
        expect(r.textContent).toContain('Solid but untested.');
        render(r, mk({review: {...review, score: 4}}));
        expect(r.textContent).toContain('4 / 6');
    });

    it('labels the review with the version it reviewed', () => {
        const r = root();
        render(r, mk({review}));
        expect(r.querySelector('.meta')!.textContent).toMatch(/^gpt-test · v3 · /u);
    });

    it('groups issues: integrity first, then error, warning, info', () => {
        const r = root();
        render(r, mk({review}));
        const groups = [...r.querySelectorAll('.issue-group')];
        expect(groups.map(g => g.querySelector('h3')!.textContent)).toEqual(['Integrity', 'error', 'warning', 'info']);
        const error = groups[1].querySelector('.issue')!;
        expect(error.textContent).not.toMatch(/L\d/u);
        expect(error.querySelector('.chip')!.textContent).toBe('bug');
        expect(groups[2].querySelector('.issue')!.textContent).toContain('L7');
        expect(groups[0].querySelector('.issue')!.textContent).toContain('looks pasted');
    });

    it('renders questions with collapsed details', () => {
        const r = root();
        render(r, mk({review}));
        const li = r.querySelector(':scope ul.questions > li')!;
        expect(li.textContent).toContain('Why a map?');
        const d = li.querySelector('details')!;
        expect(d.open).toBe(false);
        expect(d.textContent).toContain('Probes data structure choice');
    });

    it('shows stale badge only with review and snapshot', () => {
        const snapshot = {
            code: '', language: 'js', versionId: 5, capturedAt: 0,
        };
        const r = root();
        render(r, mk({review, snapshot, stale: true}));
        expect(r.textContent).toContain('Code changed since this review (v3 → v5)');
        render(r, mk({review, snapshot, stale: false}));
        expect(r.textContent).not.toContain('Code changed');
        render(r, mk({snapshot, stale: true}));
        expect(r.textContent).not.toContain('Code changed');
    });

    it('shows status messages', () => {
        const r = root();
        render(r, mk({status: 'empty'}));
        expect(r.textContent).toContain('Nothing to review yet');
        render(r, mk({status: 'no-pad'}));
        expect(r.textContent).toContain('No Rustpad pad detected in this tab');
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
        render(r, mk({review: {...review, scoreRationale: bad, issues: [{...review.issues[0], message: bad}]}}));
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
        const problem = document.createElement('textarea');
        document.body.append(analyze, problem);
        return {analyze, problem};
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
        expect(c.analyze.disabled).toBe(false);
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

        it('a tick updates only the elapsed text and keeps every other node (open details, issue rows)', () => {
            const r = root();
            const f = root();
            const s = {...prog('thinking', ['sending', 'started', 'thinking']), review};
            render(r, s, {onReveal() {}});
            renderStepper(f, s, 2000);
            const details = r.querySelector('details')!;
            details.open = true;
            const list = f.querySelector('ol.progress')!;
            const elapsed = f.querySelector('.elapsed')!;
            const before = [...r.querySelectorAll('*'), ...f.querySelectorAll('*')];
            expect(elapsed.textContent).toBe('1s');
            tickElapsed(f, s, 7500);
            expect(elapsed.textContent).toBe('6s');
            expect(f.querySelector('.elapsed')).toBe(elapsed);
            expect(f.querySelector('ol.progress')).toBe(list);
            expect(details.open).toBe(true);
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
