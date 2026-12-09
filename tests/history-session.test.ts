import {describe, expect, it} from 'vitest';
import {
    addReview,
    addSnapshot,
    expiredSessions,
    metaOf,
    newSession,
    pickSession,
    RETENTION_MS,
    SESSION_GAP_MS,
} from '../src/history/session.js';
import {review, snap} from './helpers/fixtures.js';

const pad = 'https://rustpad.io/#abc';

describe('history session', () => {
    it('records changed code only, and not an empty pad that was just opened', () => {
        const s = newSession('s1', pad, 0);
        expect(addSnapshot(s, snap('', 1, 1000), {now: 1000})).toBe(false);
        expect(addSnapshot(s, snap('a', 2, 10_000), {now: 10_000})).toBe(true);
        expect(addSnapshot(s, snap('a', 3, 20_000), {now: 20_000})).toBe(false);
        expect(s.snapshots.map(x => x.code)).toEqual(['a']);
        expect(s.language).toBe('python');
    });

    it('coalesces a typing burst into its settled state (< 5 s apart replaces)', () => {
        const s = newSession('s1', pad, 0);
        addSnapshot(s, snap('a', 1, 10_000), {now: 10_000});
        addSnapshot(s, snap('ab', 2, 12_000), {now: 12_000});
        addSnapshot(s, snap('abc', 3, 16_000), {now: 16_000});
        addSnapshot(s, snap('abcd', 4, 21_000), {now: 21_000}); // 5 s after the last: kept separately
        expect(s.snapshots.map(x => [x.code, x.versionId, x.at])).toEqual([['abc', 3, 16_000], ['abcd', 4, 21_000]]);
        expect(new Set(s.snapshots.map(x => x.seq)).size).toBe(2);
    });

    it('never replaces a snapshot a review referenced', () => {
        const s = newSession('s1', pad, 0);
        addSnapshot(s, snap('a', 1, 10_000), {now: 10_000});
        addReview(s, review('a', 1, 11_000), snap('a', 1, 10_000), {now: 11_000});
        addSnapshot(s, snap('ab', 2, 12_000), {now: 12_000});
        expect(s.snapshots.map(x => x.code)).toEqual(['a', 'ab']);
        expect(s.reviews[0].snapshotSeq).toBe(s.snapshots[0].seq);
    });

    it('links a review to the snapshot it read, re-recording one coalesced away in the meantime', () => {
        const s = newSession('s1', pad, 0);
        addSnapshot(s, snap('a', 1, 10_000), {now: 10_000});
        addSnapshot(s, snap('ab', 2, 12_000), {now: 12_000}); // Replaces 'a' while 'a' is being reviewed
        addReview(s, review('a', 1, 15_000), snap('a', 1, 10_000), {now: 15_000, problem: 'Two sum'});
        expect(s.snapshots.map(x => [x.code, x.at])).toEqual([['a', 10_000], ['ab', 12_000]]);
        const linked = s.snapshots.find(x => x.seq === s.reviews[0].snapshotSeq);
        expect(linked?.code).toBe('a');
        expect(s.problem).toBe('Two sum');
        expect(s.reviews[0]).toMatchObject({
            at: 15_000, score: 4.5, model: 'mock-model', usage: {input: 100},
        });
        expect(addReview(s, review('a', 1, 15_000), snap('a', 1, 10_000), {now: 16_000})).toBe(false);
    });

    it('caps the snapshot count by dropping unreviewed middle snapshots evenly', () => {
        const s = newSession('s1', pad, 0);
        const caps = {maxSnapshots: 10, maxCodeChars: 1e9};
        for (let i = 1; i <= 10; i++) {
            addSnapshot(s, snap(`v${i}`, i, i * 10_000), {now: i * 10_000, caps});
        }

        addReview(s, review('v2', 2, 105_000), snap('v2', 2, 20_000), {now: 105_000, caps});
        addSnapshot(s, snap('v11', 11, 110_000), {now: 110_000, caps});
        expect(s.snapshots).toHaveLength(10);
        const codes = s.snapshots.map(x => x.code);
        expect(codes[0]).toBe('v1');
        expect(codes.at(-1)).toBe('v11');
        expect(codes).toContain('v2');
    });

    it('caps total code size, keeping first, last and reviewed snapshots', () => {
        const s = newSession('s1', pad, 0);
        const caps = {maxSnapshots: 1000, maxCodeChars: 500};
        for (let i = 1; i <= 20; i++) {
            addSnapshot(s, snap(`${i}`.padEnd(100, '.'), i, i * 10_000), {now: i * 10_000, caps});
        }

        expect(s.snapshots.reduce((n, x) => n + x.code.length, 0)).toBeLessThanOrEqual(500);
        expect(s.snapshots[0].versionId).toBe(1);
        expect(s.snapshots.at(-1)?.versionId).toBe(20);
    });

    it('picks the open session for a pad and starts a new one after 2 h idle', () => {
        const s = newSession('s1', pad, 0);
        addSnapshot(s, snap('a', 1, 1000), {now: 1000});
        const index = {s1: metaOf(s)};
        expect(pickSession(index, pad, 1000 + SESSION_GAP_MS - 1)).toBe('s1');
        expect(pickSession(index, pad, 1000 + SESSION_GAP_MS)).toBeUndefined();
        expect(pickSession(index, 'https://rustpad.io/#other', 2000)).toBeUndefined();
    });

    it('expires sessions idle for more than 30 days', () => {
        const old = metaOf(newSession('old', pad, 0));
        const fresh = metaOf(newSession('fresh', pad, 10 * 86_400_000));
        expect(expiredSessions({old, fresh}, RETENTION_MS + 1)).toEqual(['old']);
    });

    it('persists changeSummary on HistoryReview when present and omits it when absent', () => {
        const s = newSession('s1', pad, 0);
        addSnapshot(s, snap('a', 1, 1000), {now: 1000});
        addReview(s, review('a', 1, 2000, {changeSummary: '  Implemented hash map lookup  '}), snap('a', 1, 1000), {now: 2000});
        expect(s.reviews[0].changeSummary).toBe('Implemented hash map lookup');

        addReview(s, review('a', 1, 3000), snap('a', 1, 1000), {now: 3000});
        expect(s.reviews[1]).not.toHaveProperty('changeSummary');

        addReview(s, review('a', 1, 4000, {changeSummary: ' \t '}), snap('a', 1, 1000), {now: 4000});
        expect(s.reviews[2]).not.toHaveProperty('changeSummary');
    });

    it('summarizes a session for the list', () => {
        const s = newSession('s1', pad, 0);
        addSnapshot(s, snap('a', 1, 1000), {now: 1000});
        addReview(s, review('a', 1, 2000, {score: 3}), snap('a', 1, 1000), {now: 2000});
        expect(metaOf(s)).toEqual({
            id: 's1', padUrl: pad, startedAt: 0, lastActivityAt: 2000, language: 'python', snapshotCount: 1, reviewCount: 1, lastScore: 3, lastScale: {min: 1, max: 6},
        });
    });
});
