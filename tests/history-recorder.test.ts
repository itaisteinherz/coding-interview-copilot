import {describe, expect, it} from 'vitest';
import {createHistoryRecorder} from '../src/background/history.js';
import {RETENTION_MS, SESSION_GAP_MS} from '../src/history/session.js';
import {
    createLock,
    deleteAllSessions,
    deleteSessions,
    INDEX_KEY,
    loadIndex,
    loadSession,
    sessionKey,
} from '../src/history/storage.js';
import type {HistoryIndex, Session} from '../src/history/types.js';
import {fakeStorage, review, snap} from './helpers/fixtures.js';

const pad = 'https://rustpad.io/#abc';

function setup(isOn = true) {
    const fake = fakeStorage();
    let t = 1_000_000;
    let n = 0;
    const flags = {enabled: isOn};
    const rec = createHistoryRecorder({
        storage: fake.storage,
        isEnabled: async () => flags.enabled,
        now: () => t,
        newId: () => `s${++n}`,
        lock: createLock(undefined),
        padUrlOf: async () => undefined,
    });
    const index = () => fake.data.get(INDEX_KEY) as HistoryIndex | undefined;
    const session = (id: string) => fake.data.get(sessionKey(id)) as Session | undefined;
    return {
        ...fake,
        rec,
        flags,
        index,
        session,
        advance(ms: number) {
            t += ms;
        },
        get now() {
            return t;
        },
    };
}

describe('history recorder', () => {
    it('startSession opens a new session for the pad even while its last one is open; later records go to it', async () => {
        const h = setup();
        await h.rec.snapshot(1, snap('a', 1, h.now), {padUrl: pad, problem: 'Top k'});
        await h.rec.review(1, review('a', 1, h.now), snap('a', 1, h.now), 'Top k');
        h.advance(60_000);
        await h.rec.startSession(1, snap('a', 1, h.now), {padUrl: pad, problem: 'Detect a cycle.'});
        h.advance(10_000);
        await h.rec.snapshot(1, snap('ab', 2, h.now));
        expect(Object.keys(h.index()!).sort()).toEqual(['s1', 's2']);
        expect(h.session('s1')!.reviews).toHaveLength(1);
        const fresh = h.session('s2')!;
        expect(fresh.problem).toBe('Detect a cycle.');
        expect(fresh.snapshots.map(x => x.code)).toEqual(['a', 'ab']);
        expect(fresh.reviews).toEqual([]);
    });

    it('records snapshots and reviews into one key per session plus the index', async () => {
        const h = setup();
        await h.rec.snapshot(1, snap('a', 1, h.now), {padUrl: pad, problem: 'Two sum'});
        h.advance(10_000);
        await h.rec.snapshot(1, snap('ab', 2, h.now));
        h.advance(1000);
        await h.rec.review(1, review('ab', 2, h.now), snap('ab', 2, h.now - 1000), 'Two sum');
        const s = h.session('s1')!;
        expect(s.padUrl).toBe(pad);
        expect(s.problem).toBe('Two sum');
        expect(s.snapshots.map(x => x.code)).toEqual(['a', 'ab']);
        expect(s.reviews).toHaveLength(1);
        expect(h.index()?.s1).toMatchObject({
            snapshotCount: 2, reviewCount: 1, lastScore: 4.5, lastScale: {min: 1, max: 6},
        });
        // Each write touches only this session's key and the index.
        expect(h.writes.filter(w => w.some(k => k.startsWith('history:session:'))).every(w => w.length === 2)).toBe(true);
    });

    it('serializes writes: snapshots arriving at once are all recorded', async () => {
        const h = setup();
        await Promise.all([1, 2, 3, 4, 5].map(async i => {
            h.advance(6000);
            return h.rec.snapshot(1, snap(`v${i}`, i, h.now), {padUrl: pad});
        }));
        expect(h.session('s1')!.snapshots.map(x => x.code)).toEqual(['v1', 'v2', 'v3', 'v4', 'v5']);
        expect(Object.keys(h.index()!)).toEqual(['s1']);
    });

    it('starts a new session after 2 h without activity on the pad, and one per pad', async () => {
        const h = setup();
        await h.rec.snapshot(1, snap('a', 1, h.now), {padUrl: pad});
        await h.rec.snapshot(2, snap('x', 1, h.now), {padUrl: 'https://rustpad.io/#other'});
        h.advance(SESSION_GAP_MS);
        await h.rec.snapshot(1, snap('b', 2, h.now), {padUrl: pad});
        expect(Object.keys(h.index()!).sort()).toEqual(['s1', 's2', 's3']);
        expect(h.session('s3')!.snapshots.map(x => x.code)).toEqual(['b']);
    });

    it('records nothing when the setting is off', async () => {
        const h = setup(false);
        await h.rec.snapshot(1, snap('a', 1, h.now), {padUrl: pad});
        expect(h.data.size).toBe(0);
        h.flags.enabled = true;
        await h.rec.snapshot(1, snap('a', 1, h.now));
        expect(h.session('s1')).toBeDefined();
    });

    it('records nothing for a tab whose pad URL is unknown', async () => {
        const h = setup();
        await h.rec.review(9, review('a', 1, h.now), snap('a', 1, h.now));
        expect(h.index()).toBeUndefined();
    });

    it('deletes sessions idle for 30 days on startup and at most once a day on write', async () => {
        const h = setup();
        await h.rec.snapshot(1, snap('a', 1, h.now), {padUrl: pad});
        h.advance(RETENTION_MS + 1);
        await h.rec.prune();
        expect(h.index()).toEqual({});
        expect(h.session('s1')).toBeUndefined();

        await h.rec.snapshot(1, snap('b', 2, h.now), {padUrl: pad}); // S2; pruned just now, so no prune on this write
        h.advance(RETENTION_MS + 1);
        await h.rec.snapshot(2, snap('c', 1, h.now), {padUrl: 'https://rustpad.io/#new'}); // A day has passed: prunes s2
        expect(Object.keys(h.index()!)).toEqual(['s3']);
    });

    it('page-side deletes go through the same storage helpers', async () => {
        const h = setup();
        await h.rec.snapshot(1, snap('a', 1, h.now), {padUrl: pad});
        await h.rec.snapshot(2, snap('x', 1, h.now), {padUrl: 'https://rustpad.io/#other'});
        await deleteSessions(h.storage, ['s1']);
        expect(Object.keys(await loadIndex(h.storage))).toEqual(['s2']);
        expect(await loadSession(h.storage, 's1')).toBeUndefined();
        await deleteAllSessions(h.storage);
        expect([...h.data.keys()].filter(k => k !== 'history:prunedAt')).toEqual([]);
    });

    it('normalizes pre-v0.6.0 stored sessions and index rows on load', async () => {
        const h = setup();
        h.data.set(INDEX_KEY, {
            legacy: {
                id: 'legacy',
                padUrl: pad,
                startedAt: 1000,
                lastActivityAt: 2000,
                language: 'python',
                snapshotCount: 1,
                reviewCount: 1,
                lastScore: 4,
                lastScale: {min: 5, max: 1}, // Invalid scale dropped on load
            },
        });
        h.data.set(sessionKey('legacy'), {
            id: 'legacy',
            padUrl: pad,
            startedAt: 1000,
            lastActivityAt: 2000,
            language: 'python',
            problem: '',
            nextSeq: 2,
            snapshots: [{
                seq: 1, at: 1000, versionId: 1, code: 'x = 1',
            }],
            reviews: [{
                at: 2000,
                snapshotSeq: 1,
                score: 4,
                summary: {overall: 'Good.'}, // Missing fields filled in
                model: 'old',
            }],
        });
        const idx = await loadIndex(h.storage);
        expect(idx.legacy.lastScale).toBeUndefined();
        const s = await loadSession(h.storage, 'legacy');
        expect(s?.reviews[0].scale).toBeUndefined();
        expect(s?.reviews[0].summary).toEqual({
            overall: 'Good.', strengths: '', weaknesses: '', complexity: '',
        });
        expect(s?.reviews[0].issues).toEqual([]);
        expect(s?.reviews[0].questions).toEqual([]);
    });
});

describe('history lock', () => {
    it('runs one task at a time, in order, and keeps going after a failure', async () => {
        const lock = createLock(undefined);
        const log: string[] = [];
        const task = (name: string, shouldFail = false) => lock(async () => {
            log.push(`${name}:start`);
            await new Promise(r => {
                setTimeout(r, 1);
            });
            log.push(`${name}:end`);
            if (shouldFail) {
                throw new Error(name);
            }
        });
        const results = await Promise.allSettled([task('a'), task('b', true), task('c')]);
        expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
        expect(log).toEqual(['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
    });

    it('also takes the cross-context Web Lock when available', async () => {
        const names: string[] = [];
        const lock = createLock({
            async request(name, cb) {
                names.push(name);
                return cb();
            },
        });
        expect(await lock(async () => 7)).toBe(7);
        expect(names).toEqual(['coding-interview-copilot-history']);
    });
});
