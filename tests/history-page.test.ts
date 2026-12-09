import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
    afterEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {createHistoryPage} from '../src/history/page.js';
import {renderList, renderSession, type ViewState} from '../src/history/render.js';
import {
    addReview,
    addSnapshot,
    metaOf,
    newSession,
} from '../src/history/session.js';
import {createLock, saveSession} from '../src/history/storage.js';
import type {SessionMeta} from '../src/history/types.js';
import {fakeStorage, review, snap} from './history-fakes.js';

const t0 = Date.UTC(2026, 10, 19, 14, 0, 0);
const evil = '<img src=x onerror="globalThis.pwned=1">';

function session(id = 's1', at = t0) {
    const s = newSession(id, `https://rustpad.io/#${id}`, at);
    addSnapshot(s, snap('def solve(nums):\n    return 0', 1, at), {now: at, problem: 'Sum two numbers'});
    addSnapshot(s, snap(`def solve(nums):\n    y = "${evil}"\n    return sum(nums)`, 2, at + 60_000), {now: at + 60_000});
    addReview(s, review(`def solve(nums):\n    y = "${evil}"\n    return sum(nums)`, 2, at + 70_000, {
        score: 3.5,
        summary: {
            overall: evil, strengths: 'S', weaknesses: 'W', complexity: 'C',
        },
        changeSummary: `Implemented solve with ${evil}`,
    }), snap('', 2, at + 60_000), {now: at + 70_000});
    addSnapshot(s, snap('def solve(nums):\n    return sum(nums)\nassert solve([1, 2]) == 3', 3, at + 120_000), {now: at + 120_000});
    return s;
}

const emptyView = (): ViewState => ({open: new Set(), modes: new Map()});
const text = (element: Element | null | undefined) => element?.textContent?.replaceAll(/\s+/gu, ' ').trim();

afterEach(() => {
    vi.useRealTimers();
});

describe('history page rendering', () => {
    it('lists sessions newest first with band-colored score pills, concise stats, and selection', () => {
        const list = document.createElement('ul');
        const row = (id: string, extra: object) => ({
            id,
            padUrl: `https://rustpad.io/#${id}`,
            startedAt: t0,
            lastActivityAt: t0 + 120_000,
            language: 'python',
            snapshotCount: 4,
            reviewCount: 1,
            ...extra,
        }) as unknown as SessionMeta;
        renderList(list, [
            row('a', {lastScore: 4, lastScale: {min: 1, max: 5}}),
            row('b', {lastScore: null, reviewCount: 0}),
            row('c', {lastScore: 3}),
        ], undefined, () => {});
        const pills = [...list.querySelectorAll('.score')];
        expect(pills.map(element => [element.className, element.textContent])).toEqual([
            ['score strong', '4 / 5'],
            ['score', '–'],
            ['score', '–'],
        ]);
        const stats = [...list.querySelectorAll('.stats')].map(element => text(element));
        expect(stats[0]).toBe('2 min · 1 review');
        expect(stats[1]).toBe('2 min · unreviewed');
        expect(stats[0]).not.toContain('snapshot');

        const picked: string[] = [];
        renderList(list, [metaOf(session('old', t0)), metaOf(session('new', t0 + 86_400_000))], 'old', id => {
            picked.push(id);
        });
        const items = [...list.querySelectorAll('button.session')];
        expect(items.map(b => (b as HTMLElement).dataset.id)).toEqual(['new', 'old']);
        expect(text(items[1])).toContain('old');
        expect(text(items[1])).toContain('2 min · 1 review');
        expect(text(items[1])).not.toContain('snapshot');
        expect(items[1].querySelector('.score')?.className).toBe('score mixed');
        expect(items[1].querySelector('.score')?.textContent).toBe('3.5 / 6');
        expect(items[1].getAttribute('aria-current')).toBe('true');
        (items[0] as HTMLButtonElement).click();
        expect(picked).toEqual(['new']);
    });

    it('renders session header with sparkline, Export, trash-bin delete icon, problem, and collapsed progress rail', () => {
        const detail = document.createElement('main');
        const s = session('scaled', t0);
        addReview(s, review('def solve(nums):\n    return sum(nums)\nassert solve([1, 2]) == 3', 3, t0 + 130_000, {
            score: 4,
            scale: {min: 1, max: 5},
            changeSummary: 'Added assertion test case',
        }), snap('def solve(nums):\n    return sum(nums)\nassert solve([1, 2]) == 3', 3, t0 + 120_000), {now: t0 + 130_000});

        let exported = 0;
        let deleted = 0;
        renderSession(detail, s, {
            onExport() {
                exported++;
            },
            onDelete() {
                deleted++;
            },
            async onCopy() {},
        }, emptyView());

        expect(text(detail.querySelector('h2'))).toBe('scaled');
        expect(detail.querySelector('svg.spark')).not.toBeNull();
        expect(detail.querySelector(':scope .detail-head .score')?.className).toBe('score strong');
        expect(detail.querySelector(':scope .detail-head .score')?.textContent).toBe('4 / 5');
        expect(detail.querySelector<HTMLElement>(':scope .detail-score')?.title).toContain('Final score 4 / 5');
        const padLink = detail.querySelector<HTMLAnchorElement>(':scope .detail-head a.url')!;
        expect(padLink).not.toBeNull();
        expect(padLink.href).toBe('https://rustpad.io/#scaled');
        expect(padLink.target).toBe('_blank');
        expect(padLink.rel).toBe('noopener noreferrer');

        const exportBtn = detail.querySelector<HTMLButtonElement>('button.primary')!;
        expect(exportBtn.textContent).toBe('Export');
        expect(exportBtn.title).toBe('Export session as Markdown');
        exportBtn.click();
        expect(exported).toBe(1);

        const trashButton = detail.querySelector<HTMLButtonElement>('button.danger.icon-btn')!;
        expect(trashButton).not.toBeNull();
        expect(trashButton.getAttribute('aria-label')).toBe('Delete session');
        expect(trashButton.getAttribute('title')).toBe('Delete session');
        expect(trashButton.querySelector('svg')).not.toBeNull();
        trashButton.click();
        expect(deleted).toBe(1);

        const problem = detail.querySelector('details.problem');
        expect(problem).not.toBeNull();
        expect(text(problem?.querySelector('summary'))).toBe('Problem statement');
        expect(text(problem?.querySelector('.pre'))).toBe('Sum two numbers');

        const steps = [...detail.querySelectorAll(':scope ol.rail > li.step')];
        expect(steps).toHaveLength(2);
        expect(steps[0].className).toContain('review');
        expect(steps[1].className).toContain('latest-review');
        expect(steps[1].className).toContain('strong');

        const firstRow = steps[0];
        const firstTime = firstRow.querySelector('.step-time')?.textContent ?? '';
        expect(firstTime).toMatch(/^\d{2}:\d{2}$/u);
        expect(firstRow.querySelector('.step-score')?.className).toBe('step-score mixed');
        expect(firstRow.querySelector('.step-score')?.textContent).toBe('3.5 / 6');
        expect(firstRow.querySelector('.step-delta')?.textContent).toBe('');
        expect(firstRow.querySelector('.step-summary')?.textContent).toBe(`Implemented solve with ${evil}`);
        expect(text(firstRow)).not.toMatch(/\+\d+\s*−\d+/u);

        const buttons = [...firstRow.querySelectorAll<HTMLButtonElement>('button.step-btn')];
        expect(buttons).toHaveLength(2);
        expect(buttons[0].textContent).toBe('View code');
        expect(buttons[0].getAttribute('aria-expanded')).toBe('false');
        expect(buttons[0].getAttribute('aria-label')).toBe(`View code at ${firstTime}`);
        expect(buttons[1].textContent).toBe('');
        expect(buttons[1].querySelector('svg')?.dataset.icon).toBe('clipboard');
        expect(buttons[1].getAttribute('aria-label')).toBe(`Copy code at ${firstTime}`);
        expect(buttons[1].title).toBe('Copy full code snapshot');
        expect(detail.querySelector('.code-drawer')).toBeNull();
    });

    it('toggles View code / Hide and switches between Code, Diff, and Review modes with integrity and unreviewed badges', () => {
        const detail = document.createElement('main');
        const s = session('diff-session', t0);
        s.reviews[0].issues.push({
            line: 2, endLine: null, severity: 'warning', category: 'integrity', message: 'Prompt injection attempt.',
        });
        const view = emptyView();
        renderSession(detail, s, {
            onExport() {},
            onDelete() {},
            async onCopy() {},
        }, view);

        const steps = [...detail.querySelectorAll(':scope ol.rail > li.step')];
        expect(steps).toHaveLength(2); // 1 review + 1 trailing unreviewed edit
        expect(steps[0].querySelector('.badge.integrity')?.textContent).toBe('Integrity');
        expect(steps[1].querySelector('.badge.unreviewed')?.textContent).toBe('Unreviewed');

        // First step (review, no previousCode): offers Code and Review tabs
        const firstViewBtn = steps[0].querySelector<HTMLButtonElement>('button.step-btn')!;
        firstViewBtn.click();
        expect(firstViewBtn.textContent).toBe('Hide');
        expect(firstViewBtn.getAttribute('aria-expanded')).toBe('true');
        expect(firstViewBtn.getAttribute('aria-controls')).toBe(`drawer-${s.reviews[0].snapshotSeq}`);
        expect(view.open.has(s.reviews[0].snapshotSeq)).toBe(true);
        const firstTabs = [...steps[0].querySelectorAll<HTMLButtonElement>(':scope .mode-tabs button')];
        expect(firstTabs.map(b => b.textContent)).toEqual(['Code', 'Review']);
        firstTabs[1].click();
        expect(view.modes.get(s.reviews[0].snapshotSeq)).toBe('review');
        expect(text(steps[0].querySelector('.review-pane'))).toContain('Prompt injection attempt.');
        expect(text(steps[0].querySelector('.review-pane'))).toContain('Why a dict?');

        // Second step (trailing edit) has previousCode: defaults to Code mode, then switches to Diff
        const secondStep = steps[1];
        const secondKey = s.snapshots.at(-1)!.seq;
        const viewBtn = secondStep.querySelector<HTMLButtonElement>('button.step-btn')!;
        viewBtn.click();
        expect(viewBtn.textContent).toBe('Hide');
        expect(viewBtn.getAttribute('aria-expanded')).toBe('true');
        expect(view.open.has(secondKey)).toBe(true);
        expect(view.modes.get(secondKey)).toBeUndefined();

        const codeLines = [...secondStep.querySelectorAll(':scope .code-drawer .line')];
        expect(codeLines.map(l => [l.className, text(l.querySelector('.no')), l.querySelector('.text')?.textContent])).toEqual([
            ['line', '1', 'def solve(nums):'],
            ['line', '2', '    return sum(nums)'],
            ['line', '3', 'assert solve([1, 2]) == 3'],
        ]);
        // Code mode reserves the .mark gutter column so switching to Diff does not shift horizontally.
        expect(codeLines[0].querySelector('.mark')).not.toBeNull();

        const modeButtons = [...secondStep.querySelectorAll<HTMLButtonElement>(':scope .mode-tabs button')];
        expect(modeButtons.map(b => b.textContent)).toEqual(['Code', 'Diff']);
        modeButtons[1].click();
        expect(view.modes.get(secondKey)).toBe('diff');
        expect(text(secondStep.querySelector('.code-meta'))).toBe('python · +1 −1');
        const diffLines = [...secondStep.querySelectorAll(':scope .code-drawer .line')];
        expect(diffLines.map(l => [l.className, text(l.querySelector('.no'))])).toEqual([
            ['line same', '1'],
            ['line del', '2'],
            ['line same', '2'],
            ['line add', '3'],
        ]);

        // Switch back to Code
        modeButtons[0].click();
        expect(view.modes.get(secondKey)).toBe('code');
        expect([...secondStep.querySelectorAll(':scope .code-drawer .line')].map(l => l.className)).toEqual(['line', 'line', 'line']);

        // Collapse via Hide
        viewBtn.click();
        expect(viewBtn.textContent).toBe('View code');
        expect(viewBtn.getAttribute('aria-expanded')).toBe('false');
        expect(viewBtn.hasAttribute('aria-controls')).toBe(false);
        expect(secondStep.querySelector('.code-drawer')).toBeNull();
        expect(view.open.has(secondKey)).toBe(false);
    });

    it('handles Copy button success, failure, and disabled buttons when snapshot is missing', async () => {
        vi.useFakeTimers();
        const detail = document.createElement('main');
        const s = session('copy-session', t0);
        // Add a second review pointing to a missing snapshot seq
        addReview(s, review('def missing(): pass', 9, t0 + 180_000, {
            score: 4,
            changeSummary: 'Reviewed missing snapshot',
        }), snap('def missing(): pass', 9, t0 + 180_000), {now: t0 + 180_000});
        const missingSeq = s.reviews[1].snapshotSeq;
        s.snapshots = s.snapshots.filter(item => item.seq !== missingSeq);

        const copied: string[] = [];
        let shouldFail = false;
        renderSession(detail, s, {
            onExport() {},
            onDelete() {},
            async onCopy(code) {
                copied.push(code);
                if (shouldFail) {
                    throw new Error('clipboard denied');
                }
            },
        }, emptyView());

        const steps = [...detail.querySelectorAll(':scope ol.rail > li.step')];
        const firstCopyBtn = steps[0].querySelectorAll<HTMLButtonElement>('button.step-btn')[1];

        // Success path
        firstCopyBtn.click();
        expect(copied).toEqual([`def solve(nums):\n    y = "${evil}"\n    return sum(nums)`]);
        await Promise.resolve();
        expect(firstCopyBtn.querySelector('svg')?.dataset.icon).toBe('check');
        expect(firstCopyBtn.title).toBe('Copied');
        expect(firstCopyBtn.classList.contains('copied')).toBe(true);
        expect(detail.querySelector('[role="status"][aria-live="polite"]')?.textContent).toMatch(/^Copied code from \d{2}:\d{2}$/u);
        vi.advanceTimersByTime(1500);
        expect(firstCopyBtn.querySelector('svg')?.dataset.icon).toBe('clipboard');
        expect(firstCopyBtn.title).toBe('Copy full code snapshot');
        expect(firstCopyBtn.classList.contains('copied')).toBe(false);

        // Failure path (no unhandled rejection)
        shouldFail = true;
        firstCopyBtn.click();
        await Promise.resolve();
        await Promise.resolve();
        expect(firstCopyBtn.querySelector('svg')?.dataset.icon).toBe('error');
        expect(firstCopyBtn.title).toBe('Copy failed');
        expect(firstCopyBtn.classList.contains('copied')).toBe(false);
        expect(firstCopyBtn.classList.contains('copy-error')).toBe(true);
        expect(detail.querySelector('[role="status"][aria-live="polite"]')?.textContent).toMatch(/^Failed to copy code from \d{2}:\d{2}$/u);
        vi.advanceTimersByTime(1500);
        expect(firstCopyBtn.querySelector('svg')?.dataset.icon).toBe('clipboard');
        expect(firstCopyBtn.title).toBe('Copy full code snapshot');
        expect(firstCopyBtn.classList.contains('copy-error')).toBe(false);

        // Missing snapshot step: both View code and Copy are disabled
        const missingButtons = [...steps[1].querySelectorAll<HTMLButtonElement>('button.step-btn')];
        expect(missingButtons.map(b => b.disabled)).toEqual([true, true]);

        // Re-rendering clears pending copy feedback timers cleanly.
        shouldFail = false;
        firstCopyBtn.click();
        await Promise.resolve();
        expect(vi.getTimerCount()).toBe(1);
        renderSession(detail, s, {
            onExport() {},
            onDelete() {},
            async onCopy() {},
        }, emptyView());
        expect(vi.getTimerCount()).toBe(0);
    });

    it('renders unreviewed-only sessions as edit milestones and empty sessions with an empty state', async () => {
        const unreviewed = newSession('unrev', 'https://rustpad.io/#unrev', t0);
        addSnapshot(unreviewed, snap('def foo():\n    return 1', 1, t0), {now: t0});
        addSnapshot(unreviewed, snap('def foo():\n    return 1\ndef bar():\n    return 2', 2, t0 + (6 * 60_000)), {now: t0 + (6 * 60_000)});

        const detail = document.createElement('main');
        const copied: string[] = [];
        renderSession(detail, unreviewed, {
            onExport() {},
            onDelete() {},
            async onCopy(code) {
                copied.push(code);
            },
        }, emptyView());

        expect(detail.querySelector('svg.spark')).toBeNull();
        expect(text(detail.querySelector('.detail-head'))).toContain('unreviewed');
        const steps = [...detail.querySelectorAll(':scope ol.rail > li.step.edit')];
        expect(steps).toHaveLength(2);
        expect(steps.map(step => step.querySelector('.step-score')?.textContent)).toEqual(['–', '–']);
        expect(steps.map(step => step.querySelector('.step-summary')?.textContent)).toEqual(['Defined foo', 'Added bar']);

        const [viewBtn, copyBtn] = [...steps[0].querySelectorAll<HTMLButtonElement>('button.step-btn')];
        viewBtn.click();
        expect(steps[0].querySelector('.code-drawer')).not.toBeNull();
        copyBtn.click();
        await Promise.resolve();
        expect(copied).toEqual(['def foo():\n    return 1']);

        // Empty session (0 snapshots)
        const empty = newSession('empty', 'https://rustpad.io/#empty', t0);
        renderSession(detail, empty, {
            onExport() {},
            onDelete() {},
            async onCopy() {},
        }, emptyView());
        expect(detail.querySelector('ol.rail')).toBeNull();
        expect(detail.querySelector('.empty')).not.toBeNull();
    });

    it('renders pre-v0.6.0 sessions lacking scale and structured summary without throwing or sparkline', () => {
        const legacy = session('legacy', t0);
        const r = legacy.reviews[0] as unknown as Record<string, unknown>;
        delete r.scale;
        delete r.changeSummary;
        r.summary = 'Legacy free-text summary.';
        const detail = document.createElement('main');
        renderSession(detail, legacy, {
            onExport() {},
            onDelete() {},
            async onCopy() {},
        }, emptyView());
        expect(detail.querySelector('svg.spark')).toBeNull();
        expect(detail.querySelector(':scope ol.rail > li.step .step-score')?.textContent).toBe('3.5');
        expect(detail.querySelector(':scope ol.rail > li.step .step-summary')?.textContent).toBe('Legacy free-text summary.');
    });

    it('never turns candidate code or model text into HTML markup (collapsed or expanded)', () => {
        const detail = document.createElement('main');
        const s = session('xss', t0);
        renderSession(detail, s, {
            onExport() {},
            onDelete() {},
            async onCopy() {},
        }, emptyView());
        expect(detail.querySelector('img')).toBeNull();

        // Expand every step across Code, Diff, and Review modes
        for (const step of detail.querySelectorAll(':scope ol.rail > li.step')) {
            step.querySelector<HTMLButtonElement>('button.step-btn')!.click();
            expect(detail.querySelector('img')).toBeNull();
            for (const modeBtn of step.querySelectorAll<HTMLButtonElement>(':scope .mode-tabs button')) {
                modeBtn.click();
                expect(detail.querySelector('img')).toBeNull();
            }
        }

        // Unsafe padUrl protocol renders as plain text, never an anchor link.
        const unsafe = session('unsafe', t0);
        const unsafeUrl = ['javascript', ':alert(1)'].join('');
        unsafe.padUrl = unsafeUrl;
        renderSession(detail, unsafe, {
            onExport() {},
            onDelete() {},
            async onCopy() {},
        }, emptyView());
        expect(detail.querySelector('a.url')).toBeNull();
        expect(detail.querySelector('p.url')?.textContent).toBe(unsafeUrl);
    });

    it('wires createHistoryPage end-to-end, preserves open/Diff state across live refresh, and resets on session switch', async () => {
        const fake = fakeStorage();
        const a = session('a', t0);
        const b = session('b', t0 + 3_600_000);
        await saveSession(fake.storage, a, {});
        await saveSession(fake.storage, b, {a: metaOf(a)});
        const list = document.createElement('ul');
        const detail = document.createElement('main');
        const clearButton = document.createElement('button');
        const status = document.createElement('p');
        const downloads: Array<[string, string]> = [];
        const copied: string[] = [];
        const answers = [false, true, true];
        const page = createHistoryPage({
            storage: fake.storage,
            lock: createLock(undefined),
            list,
            detail,
            deleteAll: clearButton,
            status,
            confirm: () => answers.shift()!,
            download(name, body) {
                downloads.push([name, body]);
            },
            async copyCode(code) {
                copied.push(code);
            },
            isRecording: async () => false,
        });
        await page.refresh();
        expect(page.selectedId).toBe('b');
        expect(status.textContent).toContain('Recording is off');
        // All code drawers start collapsed
        expect(detail.querySelector('.code-drawer')).toBeNull();

        // Copy button calls deps.copyCode with milestone's exact code
        const steps = [...detail.querySelectorAll(':scope ol.rail > li.step')];
        steps[0].querySelectorAll<HTMLButtonElement>('button.step-btn')[1].click();
        expect(copied).toEqual([`def solve(nums):\n    y = "${evil}"\n    return sum(nums)`]);

        // Open second step (trailing edit) and toggle Diff mode, then write a new snapshot and refresh
        const secondStep = steps[1];
        secondStep.querySelector<HTMLButtonElement>('button.step-btn')!.click();
        secondStep.querySelectorAll<HTMLButtonElement>(':scope .mode-tabs button')[1].click();
        expect(secondStep.querySelector(':scope .code-drawer .line.add')).not.toBeNull();

        // Add a review for seq 3 so that step keeps its key across a live refresh.
        addReview(b, review('def solve(nums):\n    return sum(nums)\nassert solve([1, 2]) == 3', 3, t0 + 3_730_000, {
            score: 4.5,
            changeSummary: 'Added assertion',
        }), snap('def solve(nums):\n    return sum(nums)\nassert solve([1, 2]) == 3', 3, t0 + 3_720_000), {now: t0 + 3_730_000});
        await saveSession(fake.storage, b, {a: metaOf(a), b: metaOf(b)});
        await page.refresh();

        // That step (seq 3) is still open and still in Diff mode after live refresh!
        const refreshedSecond = detail.querySelectorAll(':scope ol.rail > li.step')[1];
        expect(refreshedSecond.querySelector('.code-drawer')).not.toBeNull();
        expect(refreshedSecond.querySelector(':scope .code-drawer .line.add')).not.toBeNull();
        expect(refreshedSecond.querySelector<HTMLButtonElement>('button.step-btn')!.textContent).toBe('Hide');

        // Writing a new snapshot and refreshing keeps the open drawer in Diff mode while the new step starts collapsed
        addSnapshot(b, snap('def solve(nums):\n    return sum(nums)\nassert solve([1, 2]) == 3\nassert solve([]) == 0', 4, t0 + 3_790_000), {now: t0 + 3_790_000});
        await saveSession(fake.storage, b, {a: metaOf(a), b: metaOf(b)});
        await page.refresh();
        const afterSnapSteps = [...detail.querySelectorAll(':scope ol.rail > li.step')];
        expect(afterSnapSteps).toHaveLength(3);
        expect(afterSnapSteps[1].querySelector(':scope .code-drawer .line.add')).not.toBeNull();
        expect(afterSnapSteps[2].querySelector('.code-drawer')).toBeNull();

        // Switching to session 'a' resets drawers to collapsed
        list.querySelector<HTMLButtonElement>('button.session[data-id="a"]')!.click();
        await new Promise(r => {
            setTimeout(r, 50);
        });
        expect(page.selectedId).toBe('a');
        expect(detail.querySelector('.code-drawer')).toBeNull();

        // Switch back to 'b' and test Export, Delete, Delete all
        list.querySelector<HTMLButtonElement>('button.session[data-id="b"]')!.click();
        await new Promise(r => {
            setTimeout(r, 50);
        });
        detail.querySelector<HTMLButtonElement>('button.primary')!.click();
        expect(downloads[0][0]).toMatch(/^interview-b-2026-11-19-\d{4}\.md$/u);
        expect(downloads[0][1]).toContain('# Interview: b');

        const del = () => {
            detail.querySelector<HTMLButtonElement>('button.danger.icon-btn')!.click();
        };

        del(); // Declined
        await new Promise(r => {
            setTimeout(r, 50);
        });
        expect(list.querySelectorAll('li')).toHaveLength(2);
        del();
        await new Promise(r => {
            setTimeout(r, 50);
        });
        expect([...list.querySelectorAll('button.session')].map(x => (x as HTMLElement).dataset.id)).toEqual(['a']);
        clearButton.click();
        await new Promise(r => {
            setTimeout(r, 50);
        });
        expect(list.querySelectorAll('li')).toHaveLength(0);
        expect(clearButton.disabled).toBe(true);
        expect(text(detail)).toContain('No sessions yet');
    });

    it('opens on the newest session of the pad given as initialPad (the panel\'s ?pad=), else the newest overall', async () => {
        const fake = fakeStorage();
        const a1 = session('a', t0);
        const a2 = newSession('a2', 'https://rustpad.io/#a', t0 + 7_200_000);
        addSnapshot(a2, snap('y = 1', 1, t0 + 7_200_000), {now: t0 + 7_200_000});
        const b = session('b', t0 + 9_000_000);
        await saveSession(fake.storage, a1, {});
        await saveSession(fake.storage, a2, {a: metaOf(a1)});
        await saveSession(fake.storage, b, {a: metaOf(a1), a2: metaOf(a2)});
        const open = async (initialPad?: string) => {
            const page = createHistoryPage({
                storage: fake.storage,
                lock: createLock(undefined),
                list: document.createElement('ul'),
                detail: document.createElement('main'),
                deleteAll: document.createElement('button'),
                status: document.createElement('p'),
                confirm: () => false,
                download() {},
                async copyCode() {},
                isRecording: async () => true,
                initialPad,
            });
            await page.refresh();
            return page.selectedId;
        };

        expect(await open('https://rustpad.io/#a')).toBe('a2');
        expect(await open('https://rustpad.io/#unknown')).toBe('b');
        expect(await open()).toBe('b');
    });

    it('keeps View code drawer state independent for two reviews sharing the same snapshot across live refresh', async () => {
        const fake = fakeStorage();
        const code = 'def solve(x):\n    return x + 1';
        const s = newSession('shared-snap', 'https://rustpad.io/#shared-snap', t0);
        addSnapshot(s, snap(code, 1, t0), {now: t0});
        addReview(s, review(code, 1, t0 + 10_000, {
            score: 3,
            changeSummary: 'First review of shared snapshot',
        }), snap(code, 1, t0), {now: t0 + 10_000});
        addReview(s, review(code, 1, t0 + 20_000, {
            score: 3.5,
            changeSummary: 'Second review of shared snapshot',
        }), snap(code, 1, t0), {now: t0 + 20_000});
        await saveSession(fake.storage, s, {});

        const detail = document.createElement('main');
        const page = createHistoryPage({
            storage: fake.storage,
            lock: createLock(undefined),
            list: document.createElement('ul'),
            detail,
            deleteAll: document.createElement('button'),
            status: document.createElement('p'),
            confirm: () => false,
            download() {},
            async copyCode() {},
            isRecording: async () => true,
        });
        await page.refresh();

        const initialSteps = [...detail.querySelectorAll(':scope ol.rail > li.step')];
        expect(initialSteps).toHaveLength(2);
        expect(initialSteps[0].querySelector('.code-drawer')).toBeNull();
        expect(initialSteps[1].querySelector('.code-drawer')).toBeNull();

        // Open View code on the first review only.
        initialSteps[0].querySelector<HTMLButtonElement>('button.step-btn')!.click();
        expect(initialSteps[0].querySelector('.code-drawer')).not.toBeNull();
        expect(initialSteps[1].querySelector('.code-drawer')).toBeNull();

        // Trigger a live refresh by saving a new trailing snapshot.
        addSnapshot(s, snap(`${code}\nassert solve(1) == 2`, 2, t0 + 40_000), {now: t0 + 40_000});
        await saveSession(fake.storage, s, {});
        await page.refresh();

        const refreshedSteps = [...detail.querySelectorAll(':scope ol.rail > li.step')];
        expect(refreshedSteps).toHaveLength(3);
        expect(refreshedSteps[0].querySelector('.code-drawer')).not.toBeNull();
        expect(refreshedSteps[1].querySelector('.code-drawer')).toBeNull();
        expect(refreshedSteps[2].querySelector('.code-drawer')).toBeNull();
    });

    it('src/history never assigns innerHTML (all text goes in as text nodes)', () => {
        for (const f of readdirSync('src/history')) {
            expect(readFileSync(join('src/history', f), 'utf8'), f).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/u);
        }
    });
});
