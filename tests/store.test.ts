import {describe, expect, it} from 'vitest';
import {TabStore} from '../src/background/store.js';
import type {Review, Snapshot} from '../src/shared/types.js';
import type {ReviewError} from '../src/review/client.js';
import type {Pack} from '../src/shared/pack.js';

const snap = (versionId: number, code = 'x = 1'): Snapshot => ({
    code, language: 'python', versionId, capturedAt: 0,
});
const review = (v: number, qs: string[] = ['why?']): Review => ({
    score: 4, scoreRationale: '', issues: [], reviewedCode: '', reviewedVersionId: v, reviewedAt: 0, servedBy: 'm',
    questions: qs.map(question => ({question, why: '', lines: []})),
});

const u = (input: number, output: number) => ({
    input, cached: 1, output, reasoning: 2,
});

describe('TabStore usage', () => {
    it('sums usage over successful reviews, ignores errors, null before any', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        expect(s.state(1, []).totalUsage).toBeNull();
        const a = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, a.requestId, {...review(1), usage: u(10, 20)});
        const b = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, b.requestId, {kind: 'network', message: 'x'});
        const c = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, c.requestId, {...review(1), usage: u(5, 7)});
        const d = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, d.requestId, review(1));
        expect(s.state(1, []).totalUsage).toEqual({
            input: 15, cached: 2, output: 27, reasoning: 4,
        });
    });

    it('persists, hydrates, and treats old records as zero', () => {
        const a = new TabStore();
        a.onSnapshot(1, snap(1));
        const x = a.beginAnalysis(1) as {requestId: number};
        a.finishAnalysis(1, x.requestId, {...review(1), usage: u(10, 20)});
        const rec = structuredClone(a.serialize(1))!;
        const b = new TabStore();
        b.hydrate(1, rec);
        expect(b.state(1, []).totalUsage).toEqual(u(10, 20));
        const {totalUsage, ...old} = rec;
        const c = new TabStore();
        c.hydrate(2, old);
        expect(c.state(2, []).totalUsage).toBeNull();
        c.onSnapshot(2, snap(1));
        const y = c.beginAnalysis(2) as {requestId: number};
        c.finishAnalysis(2, y.requestId, {...review(1), usage: u(1, 1)});
        expect(c.state(2, []).totalUsage).toEqual(u(1, 1));
    });
});

describe('TabStore', () => {
    it('status no-pad, then no-editor, then ready', () => {
        const s = new TabStore();
        expect(s.state(1, []).status).toBe('no-pad');
        s.onNoEditor(1);
        expect(s.state(1, []).status).toBe('no-editor');
        s.onSnapshot(1, snap(1));
        expect(s.state(1, []).status).toBe('ready');
    });

    it('empty snapshot skips analysis and status is empty', () => {
        const s = new TabStore();
        expect(s.beginAnalysis(1)).toEqual({skip: 'no-snapshot'});
        s.onSnapshot(1, snap(1, '  \n '));
        expect(s.beginAnalysis(1)).toEqual({skip: 'empty'});
        expect(s.state(1, []).status).toBe('empty');
    });

    it('drops out-of-order results and marks stale', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(5));
        const a = s.beginAnalysis(1) as {requestId: number};
        const b = s.beginAnalysis(1) as {requestId: number};
        expect(s.state(1, []).status).toBe('analyzing');
        expect(s.finishAnalysis(1, b.requestId, review(5, ['two']))).toBe(true);
        expect(s.finishAnalysis(1, a.requestId, review(5, ['one']))).toBe(false);
        expect(s.state(1, []).review?.questions[0].question).toBe('two');
        expect(s.state(1, []).status).toBe('ready');
        expect(s.state(1, []).stale).toBe(false);
        s.onSnapshot(1, snap(6));
        expect(s.state(1, []).stale).toBe(true);
    });

    it('a newer version with the reviewed text (an edit undone) is not stale', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1, 'a'));
        const a = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, a.requestId, {...review(1), reviewedCode: 'a'});
        s.onSnapshot(1, snap(3, 'ab'));
        expect(s.state(1, []).stale).toBe(true);
        s.onSnapshot(1, snap(4, 'a'));
        expect(s.state(1, []).stale).toBe(false);
    });

    it('error keeps previous review', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        const a = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, a.requestId, review(1));
        const b = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, b.requestId, {kind: 'network', message: 'down'});
        const st = s.state(1, []);
        expect(st.status).toBe('error');
        expect(st.error?.kind).toBe('network');
        expect(st.review?.reviewedVersionId).toBe(1);
    });

    it('ctx carries problem and previous questions', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        s.setProblem(1, 'two sum');
        const a = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, a.requestId, review(1, ['q1', 'q2']));
        const b = s.beginAnalysis(1) as {ctx: unknown};
        expect(b.ctx).toEqual({problem: 'two sum', previousQuestions: ['q1', 'q2']});
    });

    it('drop forgets the tab', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        s.drop(1);
        expect(s.state(1, []).status).toBe('no-pad');
    });

    it('finishing after drop is rejected and does not recreate the tab', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        const a = s.beginAnalysis(1) as {requestId: number};
        s.drop(1);
        expect(s.finishAnalysis(1, a.requestId, review(1))).toBe(false);
        expect(s.state(1, []).status).toBe('no-pad');
        expect(s.has(1)).toBe(false);
    });

    it('serialize/hydrate round-trips snapshot, review and error, never an in-flight request', () => {
        const a = new TabStore();
        a.onSnapshot(1, snap(1));
        const b1 = a.beginAnalysis(1) as {requestId: number};
        a.finishAnalysis(1, b1.requestId, review(1));
        a.onSnapshot(1, snap(2));
        a.beginAnalysis(1); // In flight when the worker "dies"
        expect(a.state(1, []).status).toBe('analyzing');
        // eslint-disable-next-line unicorn/prefer-structured-clone -- deliberately a JSON round trip, standing in for persisting to storage
        const rec = JSON.parse(JSON.stringify(a.serialize(1)));
        const b = new TabStore();
        b.hydrate(1, rec);
        const st = b.state(1, []);
        expect(st.status).toBe('ready');
        expect(st.stale).toBe(true);
        expect(st.review?.reviewedVersionId).toBe(1);
        expect(st.snapshot?.versionId).toBe(2);
        const next = b.beginAnalysis(1);
        expect('requestId' in next && next.ctx.previousQuestions).toEqual(['why?']);
        expect(a.serialize(99)).toBeUndefined();
    });

    it('beginAnalysis clears a stale error and starts progress at sending', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        const a = s.beginAnalysis(1, 100) as {requestId: number};
        s.finishAnalysis(1, a.requestId, {kind: 'no-key', message: 'x'});
        expect(s.state(1, []).error?.kind).toBe('no-key');
        s.beginAnalysis(1, 200);
        const st = s.state(1, []);
        expect(st.error).toBeNull();
        expect(st.status).toBe('analyzing');
        expect(st.progress).toEqual({
            phase: 'sending', reached: ['sending'], phaseStartedAt: 200, startedAt: 200,
        });
    });

    it('a skipped begin keeps the old error', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        const a = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, a.requestId, {kind: 'no-key', message: 'x'});
        s.onSnapshot(1, snap(2, '  '));
        expect(s.beginAnalysis(1)).toEqual({skip: 'empty'});
        expect(s.state(1, []).error?.kind).toBe('no-key');
    });

    it('setPhase advances forward only, for the in-flight request only', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        const a = s.beginAnalysis(1, 10) as {requestId: number};
        expect(s.setPhase(1, a.requestId, 'thinking', 20)).toBe(true);
        expect(s.setPhase(1, a.requestId, 'started', 30)).toBe(false);
        expect(s.setPhase(1, a.requestId, 'thinking', 30)).toBe(false);
        expect(s.setPhase(1, a.requestId + 1, 'writing', 30)).toBe(false);
        expect(s.setPhase(99, 1, 'writing', 30)).toBe(false);
        expect(s.state(1, []).progress).toEqual({
            phase: 'thinking', reached: ['sending', 'thinking'], phaseStartedAt: 20, startedAt: 10,
        });
        s.finishAnalysis(1, a.requestId, review(1));
        expect(s.setPhase(1, a.requestId, 'writing', 40)).toBe(false);
        expect(s.state(1, []).progress).toBeNull();
    });

    it('an older request finishing keeps the newer in-flight progress', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        const a = s.beginAnalysis(1, 100) as {requestId: number};
        const b = s.beginAnalysis(1, 200) as {requestId: number};
        expect(s.finishAnalysis(1, a.requestId, review(1))).toBe(true);
        expect(s.state(1, []).status).toBe('analyzing');
        expect(s.state(1, []).progress).toEqual({
            phase: 'sending', reached: ['sending'], phaseStartedAt: 200, startedAt: 200,
        });
        expect(s.setPhase(1, b.requestId, 'thinking', 300)).toBe(true);
        expect(s.state(1, []).progress?.phase).toBe('thinking');
        expect(s.finishAnalysis(1, b.requestId, review(1))).toBe(true);
        expect(s.state(1, []).progress).toBeNull();
    });
});

describe('TabStore timeline, changes and asked questions', () => {
    const issue = (line: number, message: string) => ({
        line, endLine: null, severity: 'warning' as const, category: 'bug' as const, message,
    });
    const reviewWith = (v: number, at: number, score: number, issues: Array<ReturnType<typeof issue>>, qs: string[] = []): Review => ({ // eslint-disable-line max-params -- a terse fixture builder
        ...review(v, qs), reviewedAt: at, score, issues, reviewedCode: 'a\nb\nc\nd',
    });
    const run = (s: TabStore, r: Review | ReviewError, from = 0, to = 0) => {
        const a = s.beginAnalysis(1, from) as {requestId: number};
        s.finishAnalysis(1, a.requestId, r, to);
    };

    it('starts empty, then records one timeline entry per successful review with its duration and change text', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        expect(s.state(1, []).timeline).toEqual([]);
        expect(s.state(1, []).changes).toBeNull();
        run(s, reviewWith(1, 1000, 3, [issue(2, 'heap grows without bound'), issue(4, 'no guard for k')]), 100, 8100);
        const first = s.state(1, []);
        expect(first.changes).toBeNull(); // First review: nothing to compare with
        expect(first.timeline).toEqual([{
            seq: 1,
            reviewedAt: 1000,
            score: 3,
            band: 'mixed',
            durationMs: 8000,
            issues: [{
                line: 2, endLine: null, category: 'bug', message: 'heap grows without bound',
            }, {
                line: 4, endLine: null, category: 'bug', message: 'no guard for k',
            }],
            questions: [],
            change: 'first review · 2 issues',
        }]);
        run(s, {kind: 'network', message: 'down'}); // Failures add no entry
        run(s, reviewWith(1, 2000, 4, [issue(2, 'heap grows without a bound'), issue(3, 'returns unsorted output')]));
        const second = s.state(1, []);
        expect(second.timeline.map(entry => [entry.seq, entry.score, entry.change])).toEqual([[1, 3, 'first review · 2 issues'], [2, 4, '1 fixed, 1 new']]);
        expect(second.changes?.issues).toEqual(['same', 'new']);
        expect(second.changes?.fixed.map(i => i.message)).toEqual(['no guard for k']);
    });

    it('stamps each entry with its review\'s scale and bands it on that scale; an unstamped review bands on 1-6', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        run(s, reviewWith(1, 1000, 4, []));
        run(s, {...reviewWith(1, 2000, 4, []), scale: {min: 1, max: 5}});
        expect(s.state(1, []).timeline.map(entry => [entry.score, entry.band, entry.scale])).toEqual([
            [4, 'solid', undefined],
            [4, 'strong', {min: 1, max: 5}],
        ]);
        expect(s.state(1, []).timeline[0]).not.toHaveProperty('scale');
    });

    it('caps the timeline at 20 entries but keeps counting reviews', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        for (let n = 1; n <= 25; n++) {
            run(s, reviewWith(1, n, 3, []));
        }

        const {timeline} = s.state(1, []);
        expect(timeline).toHaveLength(20);
        expect(timeline[0].seq).toBe(6);
        expect(timeline.at(-1)!.seq).toBe(25);
    });

    it('ticks questions of the current review; a tick carries over to a matching question in the next review', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        run(s, reviewWith(1, 1, 3, [], ['Why a min-heap of size k?', 'What happens with ties?']));
        expect(s.setAsked(1, 'Why a min-heap of size k?', true)).toBe(true);
        expect(s.setAsked(1, 'Not a question of this review', true)).toBe(false);
        expect(s.state(1, []).asked).toEqual(['Why a min-heap of size k?']);
        s.setAsked(1, 'What happens with ties?', true);
        s.setAsked(1, 'What happens with ties?', false);
        expect(s.state(1, []).asked).toEqual(['Why a min-heap of size k?']);
        run(s, reviewWith(1, 2, 4, [], ['What happens with ties', 'Why a min-heap of size k rather than sorting?', 'Can you do it in O(n)?']));
        const st = s.state(1, []);
        expect(st.asked).toEqual(['Why a min-heap of size k rather than sorting?']);
        expect(st.changes?.newQuestions).toEqual([false, false, true]);
    });

    it('persists timeline, changes, asked and the pad URL; older records load with empty defaults', () => {
        const a = new TabStore();
        a.onSnapshot(1, snap(1), 'https://rustpad.io/#x');
        run(a, reviewWith(1, 1, 3, [issue(2, 'a b c')], ['q?']));
        run(a, reviewWith(1, 2, 4, [], ['q?']));
        a.setAsked(1, 'q?', true);
        const rec = structuredClone(a.serialize(1))!;
        const b = new TabStore();
        b.hydrate(1, rec);
        const st = b.state(1, []);
        expect(st.timeline.map(entry => entry.seq)).toEqual([1, 2]);
        expect(st.changes?.fixed).toHaveLength(1);
        expect(st.asked).toEqual(['q?']);
        expect(st.padUrl).toBe('https://rustpad.io/#x');
        run(b, reviewWith(1, 3, 5, []));
        expect(b.state(1, []).timeline.at(-1)!.seq).toBe(3);

        const {timeline: _t, changes: _c, asked: _a, padUrl: _p, reviewCount: _n, ...old} = rec;
        const c = new TabStore();
        c.hydrate(2, old);
        const legacy = c.state(2, []);
        expect(legacy.changes).toBeNull();
        expect(legacy.asked).toEqual([]);
        expect(legacy.padUrl).toBeNull();
        // The review a record from an older version holds becomes the first timeline entry.
        expect(legacy.timeline.map(entry => [entry.seq, entry.reviewedAt, entry.score])).toEqual([[1, 2, 4]]);
    });
});

describe('TabStore question pack', () => {
    const pack: Pack = {
        id: 'p1', title: 'Top k', problem: 'P', reference: '', pitfalls: [], hints: [], scoring: {}, questions: [],
    };

    it('resolves the tab\'s pack id against the given packs', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        expect(s.state(1, [pack]).pack).toBeNull();
        s.setPack(1, 'p1');
        expect(s.packId(1)).toBe('p1');
        expect(s.state(1, [pack]).pack).toEqual(pack);
        expect(s.state(1, []).pack).toBeNull(); // Deleted from storage
        s.setPack(1, null);
        expect(s.state(1, [pack]).pack).toBeNull();
    });

    it('persists the pack id; a record from before packs hydrates without one', () => {
        const a = new TabStore();
        a.onSnapshot(1, snap(1));
        a.setPack(1, 'p1');
        const rec = structuredClone(a.serialize(1))!;
        expect(rec.packId).toBe('p1');
        const b = new TabStore();
        b.hydrate(1, rec);
        expect(b.packId(1)).toBe('p1');
        const {packId: _, ...old} = rec;
        const c = new TabStore();
        c.hydrate(2, old);
        expect(c.packId(2)).toBeNull();
        expect(c.state(2, [pack]).pack).toBeNull();
    });
});

describe('TabStore interview clock', () => {
    it('starts with the first review only, manual or automatic, and stays after it', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        expect(s.state(1, []).clockStartedAt).toBeNull();
        const first = s.beginAnalysis(1, 5000);
        expect(s.state(1, []).clockStartedAt).toBe(5000);
        s.finishAnalysis(1, (first as {requestId: number}).requestId, {kind: 'network', message: 'down'}, 6000);
        s.beginAnalysis(1, 9000);
        expect(s.state(1, []).clockStartedAt).toBe(5000);
        s.resetClock(1);
        expect(s.state(1, []).clockStartedAt).toBeNull();
    });

    it('a skipped begin (empty pad) does not start it', () => {
        const s = new TabStore();
        s.onSnapshot(1, {...snap(1), code: '  '});
        s.beginAnalysis(1, 5000);
        expect(s.state(1, []).clockStartedAt).toBeNull();
    });

    it('persists; a record from before the clock hydrates to null', () => {
        const a = new TabStore();
        a.onSnapshot(1, snap(1));
        a.beginAnalysis(1, 5000);
        const rec = structuredClone(a.serialize(1))!;
        expect(rec.clockStartedAt).toBe(5000);
        const b = new TabStore();
        b.hydrate(1, rec);
        expect(b.state(1, []).clockStartedAt).toBe(5000);
        const {clockStartedAt: _, ...old} = rec;
        const c = new TabStore();
        c.hydrate(2, old);
        expect(c.state(2, []).clockStartedAt).toBeNull();
    });
});
