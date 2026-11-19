import {describe, expect, it} from 'vitest';
import {TabStore} from '../src/background/store.js';
import type {Review, Snapshot} from '../src/shared/types.js';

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
        expect(s.state(1).totalUsage).toBeNull();
        const a = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, a.requestId, {...review(1), usage: u(10, 20)});
        const b = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, b.requestId, {kind: 'network', message: 'x'});
        const c = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, c.requestId, {...review(1), usage: u(5, 7)});
        const d = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, d.requestId, review(1));
        expect(s.state(1).totalUsage).toEqual({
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
        expect(b.state(1).totalUsage).toEqual(u(10, 20));
        const {totalUsage, ...old} = rec;
        const c = new TabStore();
        c.hydrate(2, old);
        expect(c.state(2).totalUsage).toBeNull();
        c.onSnapshot(2, snap(1));
        const y = c.beginAnalysis(2) as {requestId: number};
        c.finishAnalysis(2, y.requestId, {...review(1), usage: u(1, 1)});
        expect(c.state(2).totalUsage).toEqual(u(1, 1));
    });
});

describe('TabStore', () => {
    it('status no-pad, then no-editor, then ready', () => {
        const s = new TabStore();
        expect(s.state(1).status).toBe('no-pad');
        s.onNoEditor(1);
        expect(s.state(1).status).toBe('no-editor');
        s.onSnapshot(1, snap(1));
        expect(s.state(1).status).toBe('ready');
    });

    it('empty snapshot skips analysis and status is empty', () => {
        const s = new TabStore();
        expect(s.beginAnalysis(1)).toEqual({skip: 'no-snapshot'});
        s.onSnapshot(1, snap(1, '  \n '));
        expect(s.beginAnalysis(1)).toEqual({skip: 'empty'});
        expect(s.state(1).status).toBe('empty');
    });

    it('drops out-of-order results and marks stale', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(5));
        const a = s.beginAnalysis(1) as {requestId: number};
        const b = s.beginAnalysis(1) as {requestId: number};
        expect(s.state(1).status).toBe('analyzing');
        expect(s.finishAnalysis(1, b.requestId, review(5, ['two']))).toBe(true);
        expect(s.finishAnalysis(1, a.requestId, review(5, ['one']))).toBe(false);
        expect(s.state(1).review?.questions[0].question).toBe('two');
        expect(s.state(1).status).toBe('ready');
        expect(s.state(1).stale).toBe(false);
        s.onSnapshot(1, snap(6));
        expect(s.state(1).stale).toBe(true);
    });

    it('a newer version with the reviewed text (an edit undone) is not stale', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1, 'a'));
        const a = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, a.requestId, {...review(1), reviewedCode: 'a'});
        s.onSnapshot(1, snap(3, 'ab'));
        expect(s.state(1).stale).toBe(true);
        s.onSnapshot(1, snap(4, 'a'));
        expect(s.state(1).stale).toBe(false);
    });

    it('error keeps previous review', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        const a = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, a.requestId, review(1));
        const b = s.beginAnalysis(1) as {requestId: number};
        s.finishAnalysis(1, b.requestId, {kind: 'network', message: 'down'});
        const st = s.state(1);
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
        expect(s.state(1).status).toBe('no-pad');
    });

    it('finishing after drop is rejected and does not recreate the tab', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        const a = s.beginAnalysis(1) as {requestId: number};
        s.drop(1);
        expect(s.finishAnalysis(1, a.requestId, review(1))).toBe(false);
        expect(s.state(1).status).toBe('no-pad');
        expect(s.has(1)).toBe(false);
    });

    it('serialize/hydrate round-trips snapshot, review and error, never an in-flight request', () => {
        const a = new TabStore();
        a.onSnapshot(1, snap(1));
        const b1 = a.beginAnalysis(1) as {requestId: number};
        a.finishAnalysis(1, b1.requestId, review(1));
        a.onSnapshot(1, snap(2));
        a.beginAnalysis(1); // In flight when the worker "dies"
        expect(a.state(1).status).toBe('analyzing');
        // eslint-disable-next-line unicorn/prefer-structured-clone -- deliberately a JSON round trip, standing in for persisting to storage
        const rec = JSON.parse(JSON.stringify(a.serialize(1)));
        const b = new TabStore();
        b.hydrate(1, rec);
        const st = b.state(1);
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
        expect(s.state(1).error?.kind).toBe('no-key');
        s.beginAnalysis(1, 200);
        const st = s.state(1);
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
        expect(s.state(1).error?.kind).toBe('no-key');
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
        expect(s.state(1).progress).toEqual({
            phase: 'thinking', reached: ['sending', 'thinking'], phaseStartedAt: 20, startedAt: 10,
        });
        s.finishAnalysis(1, a.requestId, review(1));
        expect(s.setPhase(1, a.requestId, 'writing', 40)).toBe(false);
        expect(s.state(1).progress).toBeNull();
    });

    it('an older request finishing keeps the newer in-flight progress', () => {
        const s = new TabStore();
        s.onSnapshot(1, snap(1));
        const a = s.beginAnalysis(1, 100) as {requestId: number};
        const b = s.beginAnalysis(1, 200) as {requestId: number};
        expect(s.finishAnalysis(1, a.requestId, review(1))).toBe(true);
        expect(s.state(1).status).toBe('analyzing');
        expect(s.state(1).progress).toEqual({
            phase: 'sending', reached: ['sending'], phaseStartedAt: 200, startedAt: 200,
        });
        expect(s.setPhase(1, b.requestId, 'thinking', 300)).toBe(true);
        expect(s.state(1).progress?.phase).toBe('thinking');
        expect(s.finishAnalysis(1, b.requestId, review(1))).toBe(true);
        expect(s.state(1).progress).toBeNull();
    });
});
