import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import type {PadRecord} from '../src/background/service-worker.js';
import {AUTO_SPACING_MS} from '../src/settings.js';
import type {Pack} from '../src/shared/pack.js';
import type {Review, Snapshot} from '../src/shared/types.js';
import {flush, makePack} from './helpers/fixtures.js';
import {
    createSwHarness,
    swReview,
    swSnap,
    type ReviewCodeFn,
} from './helpers/service-worker.js';

const PAD = 'https://rustpad.io/#abc';
const pack = makePack();
const other = makePack({id: 'p2', title: 'Cycle', problem: 'Detect a cycle.'});

function packSetup(o: {autoAnalyze?: boolean; reviewCode?: ReviewCodeFn} = {}) {
    const pads = new Map<string, PadRecord>();
    const tabs = new Map<number, unknown>();
    const packs: Pack[] = [pack, other];
    const rc = vi.fn(o.reviewCode ?? (async (s: Snapshot) => swReview(s.versionId)));
    const history = {
        snapshot: vi.fn(async () => {}),
        review: vi.fn(async () => {}),
        startSession: vi.fn(async () => {}),
        prune: vi.fn(async () => {}),
        forgetTab: vi.fn(),
    };
    const clock = {now: 1_000_000};
    const boot = (getPacks = async () => [...packs]) => createSwHarness({
        now: () => clock.now,
        settings: {autoAnalyze: o.autoAnalyze ?? false},
        reviewCode: rc,
        history,
        getPacks,
        pads,
        tabs,
        persistPads: true,
        persistTabs: true,
    });

    return {
        boot, pads, packs, rc, history, clock,
    };
}

async function reviewedTab(o: Parameters<typeof packSetup>[0] = {}) {
    const t = packSetup(o);
    const h = t.boot();
    await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, PAD);
    const p = await h.subscribe(1);
    p.send({kind: 'set-pack', packId: 'p1'});
    await flush();
    p.send({kind: 'analyze'});
    await flush();
    expect(p.sent.at(-1)!.state.timeline).toHaveLength(1);
    return {
        ...t, ...h, p,
    };
}

describe('question packs: switching questions', () => {
    it('another question clears the tab\'s reviews and starts a new History session from the current code', async () => {
        const {p, history} = await reviewedTab();
        p.send({kind: 'set-pack', packId: 'p2'});
        await flush();
        const st = p.sent.at(-1)!.state;
        expect(st.problem).toBe('Detect a cycle.');
        expect([st.review, st.error, st.changes, st.totalUsage, st.clockStartedAt]).toEqual([null, null, null, null, null]);
        expect([st.timeline, st.asked]).toEqual([[], []]);
        expect(st.snapshot).toEqual(swSnap(1));
        expect(history.startSession).toHaveBeenCalledWith(1, swSnap(1), {padUrl: PAD, problem: 'Detect a cycle.'});
    });

    it('None or the same question again keeps the reviews and the History session', async () => {
        const {p, history} = await reviewedTab();
        p.send({kind: 'set-pack', packId: 'p1'});
        await flush();
        p.send({kind: 'set-pack', packId: null});
        await flush();
        expect(p.sent.at(-1)!.state.timeline).toHaveLength(1);
        expect(history.startSession).not.toHaveBeenCalled();
    });

    it('the first pick, before any review, starts no new History session', async () => {
        const t = packSetup();
        const h = t.boot();
        await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, PAD);
        const p = await h.subscribe(1);
        p.send({kind: 'set-pack', packId: 'p1'});
        await flush();
        expect(t.history.startSession).not.toHaveBeenCalled();
    });

    it('a review still running for the old question is dropped', async () => {
        let resolve!: (r: Review) => void;
        const {p, rc, history} = await reviewedTab();
        // eslint-disable-next-line unicorn/prefer-promise-with-resolvers -- Promise.withResolvers is past this project's TypeScript lib
        rc.mockImplementationOnce(async () => new Promise<Review>(r => {
            resolve = r;
        }));
        p.send({kind: 'analyze'});
        await flush();
        expect(p.sent.at(-1)!.state.status).toBe('analyzing');
        p.send({kind: 'set-pack', packId: 'p2'});
        await flush();
        resolve(swReview(1));
        await flush();
        const st = p.sent.at(-1)!.state;
        expect([st.status, st.review]).toEqual(['ready', null]);
        expect(history.review).toHaveBeenCalledTimes(1); // Only the first question's review
    });

    it('with auto-analyze on, the code is reviewed again for the new question', async () => {
        const {
            p, rc, live, clock,
        } = await reviewedTab({autoAnalyze: true});
        const before = rc.mock.calls.length;
        p.send({kind: 'set-pack', packId: 'p2'});
        await flush();
        clock.now += AUTO_SPACING_MS; // Past the spacing between two automatic starts
        for (const timer of live()) {
            timer.cleared = true;
            timer.cb();
        }

        await flush();
        expect(rc.mock.calls.length).toBe(before + 1);
        expect(rc.mock.calls.at(-1)![1]).toMatchObject({problem: 'Detect a cycle.', previousQuestions: []});
    });
});

describe('question packs: storage and lifecycle', () => {
    it('set-pack stores the pack in the tab and the pad record and sets the problem to the pack\'s', async () => {
        const {boot, pads} = packSetup();
        const h = boot();
        await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, PAD);
        const p = await h.subscribe(1);
        expect(p.sent.at(-1)!.state.pack).toBeNull();
        p.send({kind: 'set-pack', packId: 'p1'});
        await flush();
        const st = p.sent.at(-1)!.state;
        expect(st.pack).toEqual(pack);
        expect(st.problem).toBe('Return the k most frequent.');
        expect(pads.get(PAD)).toEqual({problem: 'Return the k most frequent.', packId: 'p1'});
        // Editing the problem keeps the pack in the record, and None keeps the problem.
        p.send({kind: 'set-problem', text: 'Edited'});
        await flush();
        expect(pads.get(PAD)).toEqual({problem: 'Edited', packId: 'p1'});
        p.send({kind: 'set-pack', packId: null});
        await flush();
        expect(p.sent.at(-1)!.state.pack).toBeNull();
        expect(p.sent.at(-1)!.state.problem).toBe('Edited');
        expect(pads.get(PAD)).toStrictEqual({problem: 'Edited'});
    });

    it('a review started with a pack passes it in ctx.pack', async () => {
        const {boot, rc} = packSetup();
        const h = boot();
        await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, PAD);
        const p = await h.subscribe(1);
        p.send({kind: 'set-pack', packId: 'p1'});
        await flush();
        p.send({kind: 'analyze'});
        await flush();
        expect(rc).toHaveBeenCalledWith(swSnap(1), {problem: 'Return the k most frequent.', previousQuestions: [], pack}, expect.anything());
    });

    it('a new tab on the same pad URL gets the pack back', async () => {
        const {boot} = packSetup();
        const h = boot();
        await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, PAD);
        const chooser = await h.subscribe(1);
        chooser.send({kind: 'set-pack', packId: 'p1'});
        await flush();
        h.bg.onTabRemoved(1);
        await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 2, PAD);
        const later = await h.subscribe(2);
        const st = later.sent.at(-1)!.state;
        expect(st.pack).toEqual(pack);
        expect(st.problem).toBe('Return the k most frequent.');
    });

    it('choosing a pack that is no longer stored changes nothing', async () => {
        const {boot, pads} = packSetup();
        const h = boot();
        await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, PAD);
        const p = await h.subscribe(1);
        p.send({kind: 'set-pack', packId: 'gone'});
        await flush();
        expect(p.sent.at(-1)!.state.pack).toBeNull();
        expect(pads.has(PAD)).toBe(false);
    });

    it('the tab shows as analyzing while the packs are read, so a new snapshot starts no second review', async () => {
        const pending: Array<(packs: Pack[]) => void> = [];
        const h = createSwHarness({
            settings: {autoAnalyze: true},
            getPacks: async () => new Promise<Pack[]>(resolve => {
                pending.push(resolve);
            }),
        });
        await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, PAD);
        const p = await h.subscribe(1); // Arms the pad tab at once
        p.send({kind: 'analyze'});
        await flush();
        await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(2, 'x = 2')}, 1, PAD);
        await flush();
        for (const resolve of pending) {
            resolve([pack]);
        }

        await flush();
        expect(h.rc).toHaveBeenCalledTimes(1);
    });

    it('a pack deleted while the panel is open disappears from it and passes null to analyze', async () => {
        const {boot, packs, rc} = packSetup();
        const h = boot();
        await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, PAD);
        const p = await h.subscribe(1);
        p.send({kind: 'set-pack', packId: 'p1'});
        await flush();
        expect(p.sent.at(-1)!.state.pack).toEqual(pack);
        packs.length = 0;
        await h.bg.onPacksChanged();
        expect(p.sent.at(-1)!.state.pack).toBeNull();
        p.send({kind: 'analyze'});
        await flush();
        expect((rc.mock.calls[0] as any)[1].pack).toBeNull();
    });

    it('after a restart, the panel never sees the pack as none while the packs load', async () => {
        const {boot} = packSetup();
        const first = boot();
        await first.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 5, PAD);
        const chooser = await first.subscribe(5);
        chooser.send({kind: 'set-pack', packId: 'p1'});
        await flush();
        const pending: Array<(packs: Pack[]) => void> = [];
        const second = boot(async () => new Promise<Pack[]>(resolve => {
            pending.push(resolve);
        }));
        const p = await second.subscribe(5);
        await second.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(2)}, 5, PAD); // Pushes while the packs are loading
        for (const resolve of pending) {
            resolve([pack]);
        }

        await flush();
        expect(p.sent.length).toBeGreaterThan(0);
        expect(p.sent.map(m => m.state.pack?.id ?? null)).toEqual(p.sent.map(() => 'p1'));
    });

    it('a worker restart hydrates the tab\'s pack', async () => {
        const {boot, pads} = packSetup();
        const first = boot();
        await first.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 5, PAD);
        const chooser = await first.subscribe(5);
        chooser.send({kind: 'set-pack', packId: 'p1'});
        await flush();
        pads.clear(); // Only the persisted tab can bring the pack back
        const restarted = await boot().subscribe(5);
        expect(restarted.sent.at(-1)!.state.pack).toEqual(pack);
    });
});
