import {describe, expect, it} from 'vitest';
import {render, syncControls} from '../src/sidepanel/render.js';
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
    status: 'ready', snapshot: null, review: null, error: null, stale: false, problem: '', progress: null,
};
const mk = (p: Partial<PanelState> = {}): PanelState => ({...base, ...p});
const root = () => document.createElement('div');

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

        it('marks done, current and pending phases with elapsed seconds', () => {
            const r = root();
            render(r, prog('writing', ['sending', 'started', 'thinking', 'writing']), {now: 4500});
            const items = [...r.querySelectorAll(':scope > ol.progress > li')];
            expect(items).toHaveLength(5);
            expect(items.map(li => li.className)).toEqual(['done', 'done', 'done', 'current', '']);
            expect(items.map(li => li.firstChild?.textContent)).toEqual([
                'Sending code', 'Model started', 'Thinking', 'Writing review', 'Checking result',
            ]);
            expect(items[3].querySelector(':scope > span.elapsed')?.textContent).toBe('3s');
            expect(r.querySelectorAll(':scope span.elapsed')).toHaveLength(1);
        });

        it('marks unreached earlier phases as skipped', () => {
            const r = root();
            render(r, prog('writing', ['sending', 'started', 'writing']), {now: 4500});
            expect([...r.querySelectorAll(':scope > ol.progress > li')].map(li => li.className)).toEqual(['done', 'done', 'skipped', 'current', '']);
        });

        it('is idempotent and has no stepper otherwise', () => {
            const r = root();
            const s = prog('sending', ['sending']);
            render(r, s, {now: 2000});
            const first = r.innerHTML;
            render(r, s, {now: 2000});
            expect(r.innerHTML).toBe(first);
            render(r, mk({review}));
            expect(r.querySelector(':scope > ol.progress')).toBeNull();
            render(r, mk({status: 'analyzing'}));
            expect(r.querySelector(':scope > ol.progress')).toBeNull();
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
