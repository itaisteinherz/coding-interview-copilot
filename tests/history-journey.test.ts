import {describe, expect, it} from 'vitest';
import {clock} from '../src/history/format.js';
import {
    buildJourney,
    sessionSparklineScores,
    summarizeCodeChange,
    UNREVIEWED_INTERVAL_MS,
} from '../src/history/journey.js';
import {addReview, addSnapshot, newSession} from '../src/history/session.js';
import type {HistoryReview, Session} from '../src/history/types.js';
import {review, snap} from './history-fakes.js';

const pad = 'https://rustpad.io/#journey';
const scale1to5 = {min: 1, max: 5};
const scale1to6 = {min: 1, max: 6};
const mins = (n: number) => n * 60_000;

describe('history journey', () => {
    it('builds chronological review milestones using persisted changeSummary, band, and score delta', () => {
        const s = newSession('s1', pad, 0);
        const code1 = [
            'def two_sum(nums, target):',
            '    for i in range(len(nums)):',
            '        for j in range(i + 1, len(nums)):',
            '            if nums[i] + nums[j] == target:',
            '                return [i, j]',
            '',
        ].join('\n');
        const code2 = [
            'def two_sum(nums, target):',
            '    seen = {}',
            '    for i, n in enumerate(nums):',
            '        if target - n in seen:',
            '            return [seen[target - n], i]',
            '        seen[n] = i',
            '',
        ].join('\n');
        const code3 = [
            'def two_sum(nums: list[int], target: int) -> list[int]:',
            '    seen: dict[int, int] = {}',
            '    for i, n in enumerate(nums):',
            '        if target - n in seen:',
            '            return [seen[target - n], i]',
            '        seen[n] = i',
            '    return []',
            '',
        ].join('\n');

        const t1 = 1_700_000_000_000;
        const t2 = t1 + mins(3);
        const t3 = t1 + mins(6);

        addSnapshot(s, snap(code1, 1, t1 - 10_000), {now: t1 - 10_000});
        addReview(
            s,
            review(code1, 1, t1, {
                score: 2,
                scale: scale1to5,
                changeSummary: 'Wrote nested-loop brute-force search',
            }),
            snap(code1, 1, t1 - 10_000),
            {now: t1},
        );

        addSnapshot(s, snap(code2, 2, t2 - 10_000), {now: t2 - 10_000});
        addReview(
            s,
            review(code2, 2, t2, {
                score: 3.5,
                scale: scale1to5,
                changeSummary: 'Switched nested loop to hash map lookup',
            }),
            snap(code2, 2, t2 - 10_000),
            {now: t2},
        );

        addSnapshot(s, snap(code3, 3, t3 - 10_000), {now: t3 - 10_000});
        addReview(
            s,
            review(code3, 3, t3, {
                score: 3.5,
                scale: scale1to5,
                changeSummary: 'Added input type annotations',
            }),
            snap(code3, 3, t3 - 10_000),
            {now: t3},
        );

        const steps = buildJourney(s);
        expect(steps).toHaveLength(3);
        expect(steps.map(step => step.kind)).toEqual(['review', 'review', 'review']);
        expect(steps.map(step => step.at)).toEqual([t1, t2, t3]);
        expect(steps.map(step => step.key)).toEqual(s.snapshots.map(x => x.seq));
        expect(steps.map(step => step.score)).toEqual([2, 3.5, 3.5]);
        expect(steps.map(step => step.band)).toEqual(['mixed', 'solid', 'solid']);
        expect(steps.map(step => step.summary)).toEqual([
            'Wrote nested-loop brute-force search',
            'Switched nested loop to hash map lookup',
            'Added input type annotations',
        ]);
        for (const step of steps) {
            expect(step.summary).not.toMatch(/[+\-−]\d+/u);
            expect(step.summary).not.toMatch(/\bissue/iu);
        }

        expect(steps.map(step => step.delta)).toEqual([
            {dir: 'flat', symbol: '', title: 'First review'},
            {dir: 'up', symbol: '▲', title: 'Up from 2'},
            {dir: 'flat', symbol: '=', title: 'Same as 3.5'},
        ]);
        expect(steps[0].title).toBe(`#1 · ${clock(t1)} · 2 / 5 — Wrote nested-loop brute-force search`);
        expect(steps[1].title).toBe(`#2 · ${clock(t2)} · 3.5 / 5 — Switched nested loop to hash map lookup`);
        expect(steps[2].title).toBe(`#3 · ${clock(t3)} · 3.5 / 5 — Added input type annotations`);
        expect(steps.map(step => step.code)).toEqual([code1, code2, code3]);
        expect(steps.map(step => step.previousCode)).toEqual([undefined, code1, code2]);
    });

    it('falls back to summary.overall (or legacy string summary) for stored reviews lacking changeSummary', () => {
        const s = newSession('s-legacy', pad, 0);
        const t1 = 1_700_000_000_000;
        const t2 = t1 + mins(1);
        const t3 = t1 + mins(2);

        addSnapshot(s, snap('x = 1', 1, t1 - 5000), {now: t1 - 5000});
        addReview(
            s,
            review('x = 1', 1, t1, {
                score: 3.5,
                scale: scale1to5,
                summary: {
                    overall: 'Clean recursive\napproach.',
                    strengths: 'Readable.',
                    weaknesses: 'No memoization.',
                    complexity: 'O(2^n).',
                },
            }),
            snap('x = 1', 1, t1 - 5000),
            {now: t1},
        );

        addSnapshot(s, snap('x = 2', 2, t2 - 5000), {now: t2 - 5000});
        const legacyReview = {
            at: t2,
            snapshotSeq: s.snapshots[1].seq,
            score: 4,
            summary: 'Legacy single-string\nsummary',
            issues: [],
            questions: [],
            model: 'old-model',
        } as unknown as HistoryReview;
        s.reviews.push(legacyReview);

        addSnapshot(s, snap('x = 3', 3, t3 - 5000), {now: t3 - 5000});
        addReview(
            s,
            review('x = 3', 3, t3, {
                score: 4,
                scale: scale1to5,
                summary: {
                    overall: ' \t ',
                    strengths: '',
                    weaknesses: '',
                    complexity: '',
                },
            }),
            snap('x = 3', 3, t3 - 5000),
            {now: t3},
        );

        const steps = buildJourney(s);
        expect(steps).toHaveLength(3);
        expect(steps[0].summary).toBe('Clean recursive approach.');
        expect(steps[1].summary).toBe('Legacy single-string summary');
        expect(steps[1].scale).toBeUndefined();
        expect(steps[1].band).toBeNull();
        expect(steps[1].delta).toEqual({dir: 'flat', symbol: '', title: 'Score range not recorded'});
        expect(steps[1].title).toBe(`#2 · ${clock(t2)} · 4 — Legacy single-string summary`);
        expect(steps[2].delta).toEqual({dir: 'flat', symbol: '', title: 'Score range not recorded'});
        expect(steps[2].summary).toBe('Reviewed');

        // Consecutive pre-v0.6.0 reviews lacking scale report 'Score range not recorded' (not 'The score range changed').
        const bothLegacy: Session = {
            ...newSession('s-both-legacy', pad, 0),
            snapshots: [
                {
                    seq: 1, at: t1 - 5000, versionId: 1, code: 'a = 1',
                },
                {
                    seq: 2, at: t2 - 5000, versionId: 2, code: 'a = 2',
                },
            ],
            reviews: [
                {
                    at: t1,
                    snapshotSeq: 1,
                    score: 3,
                    summary: 'First legacy review',
                    issues: [],
                    questions: [],
                    model: 'old-model',
                } as unknown as HistoryReview,
                {
                    at: t2,
                    snapshotSeq: 2,
                    score: 4,
                    summary: 'Second legacy review',
                    issues: [],
                    questions: [],
                    model: 'old-model',
                } as unknown as HistoryReview,
            ],
        };
        expect(buildJourney(bothLegacy)[1].delta).toEqual({dir: 'flat', symbol: '', title: 'Score range not recorded'});

        // First review with empty summary falls back to 'First review'.
        const emptyFirst = newSession('s-empty-summary', pad, 0);
        addSnapshot(emptyFirst, snap('y = 1', 1, t1), {now: t1});
        addReview(
            emptyFirst,
            review('y = 1', 1, t1 + 1000, {
                score: 3,
                scale: scale1to5,
                summary: {
                    overall: ' \n ', strengths: '', weaknesses: '', complexity: '',
                },
            }),
            snap('y = 1', 1, t1),
            {now: t1 + 1000},
        );
        expect(buildJourney(emptyFirst)[0].summary).toBe('First review');
    });

    it('handles mid-session scale changes in delta and sessionSparklineScores', () => {
        const s = newSession('s-scale', pad, 0);
        const t1 = 1_700_000_000_000;
        const t2 = t1 + mins(1);
        const t3 = t1 + mins(2);

        addSnapshot(s, snap('v1', 1, t1 - 5000), {now: t1 - 5000});
        addReview(s, review('v1', 1, t1, {score: 4, scale: scale1to6, changeSummary: 'Initial draft'}), snap('v1', 1, t1 - 5000), {now: t1});

        addSnapshot(s, snap('v2', 2, t2 - 5000), {now: t2 - 5000});
        addReview(s, review('v2', 2, t2, {score: 3, scale: scale1to5, changeSummary: 'Refactored loop'}), snap('v2', 2, t2 - 5000), {now: t2});

        addSnapshot(s, snap('v3', 3, t3 - 5000), {now: t3 - 5000});
        addReview(s, review('v3', 3, t3, {score: 1.5, scale: scale1to5, changeSummary: 'Introduced regression'}), snap('v3', 3, t3 - 5000), {now: t3});

        const steps = buildJourney(s);
        expect(steps[1].delta).toEqual({dir: 'flat', symbol: '', title: 'The score range changed'});
        expect(steps[2].delta).toEqual({dir: 'down', symbol: '▼', title: 'Down from 3'});
        expect(steps[2].band).toBe('weak');

        expect(sessionSparklineScores(s)).toEqual({
            scores: [3, 1.5],
            scale: scale1to5,
            band: 'weak',
        });

        const unreviewed = newSession('s-unreviewed', pad, 0);
        addSnapshot(unreviewed, snap('def f(): pass', 1, t1), {now: t1});
        expect(sessionSparklineScores(unreviewed)).toBeNull();

        const legacyFinal: Session = {
            ...newSession('s-legacy-final', pad, 0),
            snapshots: [{
                seq: 1, at: t1, versionId: 1, code: 'x = 1',
            }],
            reviews: [{
                at: t1 + 1000,
                snapshotSeq: 1,
                score: 4,
                summary: 'Legacy',
                issues: [],
                questions: [],
                model: 'old',
            } as unknown as HistoryReview],
        };
        expect(sessionSparklineScores(legacyFinal)).toBeNull();
    });

    it('appends one trailing unreviewed edit milestone with a content-based summary when code changed after the last review', () => {
        const s = newSession('s-trailing', pad, 0);
        const t1 = 1_700_000_000_000;
        const reviewedCode = 'def two_sum(nums, target):\n    return [0, 1]\n';
        const afterCode = `${reviewedCode}assert two_sum([2, 7], 9) == [0, 1]\n`;

        addSnapshot(s, snap(reviewedCode, 1, t1), {now: t1});
        addReview(s, review(reviewedCode, 1, t1 + 5000, {score: 3.5, scale: scale1to5, changeSummary: 'Stubbed two_sum'}), snap(reviewedCode, 1, t1), {now: t1 + 5000});
        addSnapshot(s, snap(afterCode, 2, t1 + 20_000), {now: t1 + 20_000});

        const steps = buildJourney(s);
        expect(steps).toHaveLength(2);
        expect(steps[1]).toMatchObject({
            key: s.snapshots[1].seq,
            kind: 'edit',
            at: t1 + 20_000,
            score: null,
            scale: undefined,
            band: null,
            delta: null,
            summary: 'Added assertion test case',
            code: afterCode,
            previousCode: reviewedCode,
            hasIntegrity: false,
        });
        expect(steps[1].summary).not.toMatch(/[+\-−]\d+/u);

        // When final snapshot reverts to the exact reviewed code, no trailing step is appended.
        addSnapshot(s, snap(reviewedCode, 3, t1 + 40_000), {now: t1 + 40_000});
        expect(buildJourney(s)).toHaveLength(1);
    });

    it('groups unreviewed-only sessions into 5-minute milestones with content-based summaries', () => {
        expect(UNREVIEWED_INTERVAL_MS).toBe(5 * 60_000);

        const base = 1_700_000_000_000;
        const s = newSession('s-unreviewed-only', pad, base);
        const code0 = 'def bfs(graph, start):\n    return []\n';
        const code1 = 'def bfs(graph, start):\n    queue = [start]\n    return queue\n';
        const code2 = 'def bfs(graph, start):\n    queue = [start]\n    visited = set()\n    return list(visited)\n';
        const code6 = `${code2}\nclass LRUCache:\n    pass\n`;
        const code7 = `${code6}\nassert bfs({}, 0) == []\n`;
        const code8 = `${code7}assert bfs({0: [1]}, 0) == [0, 1]\n`;

        addSnapshot(s, snap(code0, 1, base), {now: base});
        addSnapshot(s, snap(code1, 2, base + mins(1)), {now: base + mins(1)});
        addSnapshot(s, snap(code2, 3, base + mins(2)), {now: base + mins(2)});
        addSnapshot(s, snap(code6, 4, base + mins(6)), {now: base + mins(6)});
        addSnapshot(s, snap(code7, 5, base + mins(7)), {now: base + mins(7)});
        addSnapshot(s, snap(code8, 6, base + mins(8)), {now: base + mins(8)});

        const steps = buildJourney(s);
        expect(steps.map(step => step.at)).toEqual([base, base + mins(6), base + mins(8)]);
        expect(steps.every(step => step.kind === 'edit' && step.score === null && step.band === null && step.delta === null)).toBe(true);
        expect(steps.map(step => step.summary)).toEqual([
            'Defined bfs',
            'Added LRUCache',
            'Added test assertions',
        ]);
        expect(steps.map(step => step.previousCode)).toEqual([undefined, code0, code6]);
        expect(steps.map(step => step.code)).toEqual([code0, code6, code8]);

        // Additional content-based summary patterns.
        expect(summarizeCodeChange(undefined, 'function solve(nums) {\n    return nums;\n}')).toBe('Defined solve');
        expect(summarizeCodeChange('function solve(nums) {\n    return nums;\n}', 'function solve(nums) {\n    return nums.sort();\n}')).toBe('Updated solve()');
        expect(summarizeCodeChange('const a = 1;\n', 'const a = 1;\nconst total = computeWeightedAverageAcrossAllBuckets(items);\n')).toBe('const total = computeWeightedAverageAcrossAllBucket…');
        expect(summarizeCodeChange(undefined, '   \n{}\n')).toBe('Initial code');
        expect(summarizeCodeChange('const a = 1;\n', '')).toBe('Updated code');

        // 1 snapshot yields 1 step; 0 snapshots yields [].
        const single = newSession('s-one', pad, base);
        addSnapshot(single, snap('function solve() {}', 1, base), {now: base});
        expect(buildJourney(single)).toHaveLength(1);
        expect(buildJourney(single)[0].summary).toBe('Defined solve');

        const empty = newSession('s-empty', pad, base);
        expect(buildJourney(empty)).toEqual([]);
    });

    it('handles a review whose snapshotSeq is missing from session.snapshots', () => {
        const t1 = 1_700_000_000_000;
        const s: Session = {
            ...newSession('s-missing', pad, t1),
            snapshots: [],
            reviews: [
                {
                    at: t1 + 1000,
                    snapshotSeq: 999,
                    score: 3,
                    scale: scale1to5,
                    summary: {
                        overall: 'Missing snapshot review.',
                        strengths: '',
                        weaknesses: '',
                        complexity: '',
                    },
                    issues: [],
                    questions: [],
                    model: 'mock-model',
                },
                {
                    at: t1 + 2000,
                    snapshotSeq: 1000,
                    score: 4,
                    scale: scale1to5,
                    changeSummary: 'Second missing snapshot review',
                    summary: {
                        overall: 'Second.',
                        strengths: '',
                        weaknesses: '',
                        complexity: '',
                    },
                    issues: [],
                    questions: [],
                    model: 'mock-model',
                },
            ],
        };

        const steps = buildJourney(s);
        expect(steps).toHaveLength(2);
        expect(steps[0].code).toBeUndefined();
        expect(steps[0].previousCode).toBeUndefined();
        expect(steps[0].key).toBe(-1);
        expect(steps[0].summary).toBe('Missing snapshot review.');
        expect(steps[1].code).toBeUndefined();
        expect(steps[1].key).toBe(-2);
    });

    it('assigns distinct deterministic keys when multiple reviews share the same snapshotSeq', () => {
        const t1 = 1_700_000_000_000;
        const s = newSession('s-dup-seq', pad, t1);
        const code = 'def solve(x):\n    return x\n';
        addSnapshot(s, snap(code, 1, t1), {now: t1});
        addReview(s, review(code, 1, t1 + 1000, {
            score: 3,
            scale: scale1to5,
            changeSummary: 'First review of snapshot',
        }), snap(code, 1, t1), {now: t1 + 1000});
        addReview(s, review(code, 1, t1 + 2000, {
            score: 3.5,
            scale: scale1to5,
            changeSummary: 'Second review of same snapshot',
        }), snap(code, 1, t1), {now: t1 + 2000});
        addReview(s, review(code, 1, t1 + 3000, {
            score: 4,
            scale: scale1to5,
            changeSummary: 'Third review of same snapshot',
        }), snap(code, 1, t1), {now: t1 + 3000});

        expect(s.snapshots).toHaveLength(1);
        expect(s.reviews.map(r => r.snapshotSeq)).toEqual([1, 1, 1]);

        const steps = buildJourney(s);
        expect(steps).toHaveLength(3);
        expect(steps.map(step => step.key)).toEqual([1, -2, -3]);
        expect(new Set(steps.map(step => step.key)).size).toBe(3);
    });

    it('attributes edited definition headers to the modified definition rather than an earlier one', () => {
        const beforeLine1 = 'def two_sum(nums, target):\n    return []\n';
        const afterLine1 = 'def two_sum(nums: list[int], target: int) -> list[int]:\n    return []\n';
        expect(summarizeCodeChange(beforeLine1, afterLine1)).toBe('Updated two_sum()');

        const beforeSecond = [
            'def helper():',
            '    return 1',
            '',
            'def solve(x):',
            '    return x',
            '',
        ].join('\n');
        const afterSecond = [
            'def helper():',
            '    return 1',
            '',
            'def solve(x: int) -> int:',
            '    return x',
            '',
        ].join('\n');
        expect(summarizeCodeChange(beforeSecond, afterSecond)).toBe('Updated solve()');

        const beforePureDelete = [
            'def solve(x):',
            '    debug = x',
            '    return x',
            '',
        ].join('\n');
        const afterPureDelete = [
            'def solve(x):',
            '    return x',
            '',
        ].join('\n');
        expect(summarizeCodeChange(beforePureDelete, afterPureDelete)).toBe('Updated solve()');
    });
});
