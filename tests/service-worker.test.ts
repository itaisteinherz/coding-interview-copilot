import {
    afterEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {createBackground, type PadRecord, type PortLike} from '../src/background/service-worker.js';
import {TabStore} from '../src/background/store.js';
import {
    AUTO_SPACING_MS,
    DEFAULT_SETTINGS as SHIPPED_DEFAULTS,
    originOf,
    type Settings,
} from '../src/settings.js';
import type {ReviewError} from '../src/review/client.js';
import type {Pack} from '../src/shared/pack.js';
import type {
    PanelToWorker,
    Review,
    Snapshot,
    WorkerToPanel,
    WorkerToTab,
} from '../src/shared/types.js';

// These tests drive reviews by hand (auto-analyze tests turn it on explicitly).
const DEFAULT_SETTINGS = {...SHIPPED_DEFAULTS, autoAnalyze: false};

const snap = (versionId: number): Snapshot => ({
    code: 'x = 1', language: 'python', versionId, capturedAt: 0,
});
const review = (v: number): Review => ({
    score: 4, scale: {min: 1, max: 6}, summary: {
        overall: '', strengths: '', weaknesses: '', complexity: '',
    }, issues: [], questions: [], reviewedCode: '', reviewedVersionId: v, reviewedAt: 0, servedBy: 'm',
});
const flush = () => new Promise(r => {
    setImmediate(r);
});

function fakePort() {
    let onMessage: (m: PanelToWorker) => void = () => {};
    let onDis: () => void = () => {};
    const sent: WorkerToPanel[] = [];
    const port: PortLike = {
        postMessage(m) {
            sent.push(m);
        },
        onMessage: {
            addListener(cb) {
                onMessage = cb;
            },
        },
        onDisconnect: {
            addListener(cb) {
                onDis = cb;
            },
        },
    };
    return {
        port,
        sent,
        send(m: PanelToWorker) {
            onMessage(m);
        },
        disconnect() {
            onDis();
        },
    };
}

function setup(settings: Partial<Settings> = {}, rc = vi.fn(async (s: Snapshot) => review(s.versionId))) {
    const store = new TabStore();
    const timers: Array<{cb: () => void; ms: number; cleared: boolean}> = [];
    const cfg: Settings = {...DEFAULT_SETTINGS, ...settings};
    const sendToTab = vi.fn(async (_tabId: number, _m: WorkerToTab) => {});
    if (!settings.apiKeys) {
        cfg.apiKeys = {[originOf(cfg.baseUrl)]: 'k'};
    }

    const bg = createBackground({
        store,
        getSettings: async () => cfg,
        reviewCode: rc,
        sendToTab,
        setTimeout(cb, ms) {
            timers.push({cb, ms, cleared: false});
            return timers.length - 1;
        },
        clearTimeout(h) {
            timers[h as number].cleared = true;
        },
    });
    const live = () => timers.filter(t => !t.cleared);
    // What the options page does: write the settings; the worker hears it through storage.onChanged.
    const change = async (patch: Partial<Settings>) => {
        const before = {...cfg};
        Object.assign(cfg, patch);
        await bg.onSettingsChanged(before, {...cfg});
    };

    return {
        bg, store, rc, timers, live, cfg, sendToTab, change,
    };
}

describe('service worker', () => {
    it('analyze calls reviewCode with snapshot, ctx and settings, and pushes state', async () => {
        const {bg, rc} = setup({model: 'm1', baseUrl: 'https://api.together.ai/v1', scoreScale: {min: 0, max: 100}});
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(3)}, 7);
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 7});
        await flush();
        expect(p.sent.at(-1)!.state.status).toBe('ready');
        p.send({kind: 'set-problem', text: 'prob'});
        p.send({kind: 'analyze'});
        await flush();
        expect(rc).toHaveBeenCalledWith(snap(3), {problem: 'prob', previousQuestions: [], pack: null}, {
            apiKey: 'k', model: 'm1', baseUrl: 'https://api.together.ai/v1', reasoningEffort: 'low', scale: {min: 0, max: 100}, cacheKey: 'cic-tab-7', signal: expect.any(AbortSignal), onPhase: expect.any(Function),
        });
        const states = p.sent.map(m => m.state.status);
        expect(states).toContain('analyzing');
        expect(p.sent.at(-1)!.state.review?.reviewedVersionId).toBe(3);
    });

    it('passes only the key for the active provider\'s origin', async () => {
        const apiKeys = {'https://api.openai.com': 'sk-openai', 'https://api.together.ai': 'tg-key'};
        const {bg, rc} = setup({apiKeys, baseUrl: 'https://api.together.ai/v1'});
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 1});
        p.send({kind: 'analyze'});
        await flush();
        expect((rc.mock.calls[0] as any)[2].apiKey).toBe('tg-key');
    });

    it('passes through a no-key error without extra handling', async () => {
        const rc = vi.fn(async () => ({kind: 'no-key' as const, message: 'no key'}));
        const {bg} = setup({apiKeys: {}}, rc as never);
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 1});
        p.send({kind: 'analyze'});
        await flush();
        expect(p.sent.at(-1)!.state.status).toBe('error');
        expect(p.sent.at(-1)!.state.error?.kind).toBe('no-key');
    });

    it('stops pushing to a disconnected port', async () => {
        const {bg} = setup();
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 1});
        await flush();
        p.disconnect();
        const n = p.sent.length;
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
        expect(p.sent.length).toBe(n);
    });

    it('restores problem from session storage on subscribe', async () => {
        const store = new TabStore();
        const bg = createBackground({
            store, getSettings: async () => DEFAULT_SETTINGS, reviewCode: vi.fn() as never,
            loadPad: async () => ({problem: 'saved'}),
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 2, 'https://rustpad.io/#x');
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 2});
        await flush();
        expect(p.sent.at(-1)!.state.problem).toBe('saved');
    });

    describe('problem per pad', () => {
        const PAD = 'https://rustpad.io/#abc';
        function padSetup() {
            const pads = new Map<string, PadRecord>();
            const savePad = vi.fn(async (url: string, rec: PadRecord) => {
                pads.set(url, rec);
            });
            const bg = createBackground({
                store: new TabStore(), getSettings: async () => DEFAULT_SETTINGS, reviewCode: vi.fn() as never,
                loadPad: async url => pads.get(url),
                savePad,
            });
            const problemOf = async (tabId: number) => {
                const p = fakePort();
                bg.onPanelConnect(p.port);
                p.send({kind: 'subscribe', tabId});
                await flush();
                return p.sent.at(-1)!.state.problem;
            };

            const setProblem = async (tabId: number, text: string) => {
                const p = fakePort();
                bg.onPanelConnect(p.port);
                p.send({kind: 'subscribe', tabId});
                p.send({kind: 'set-problem', text});
                await flush();
            };

            return {
                bg, pads, savePad, problemOf, setProblem,
            };
        }

        it('keeps the problem per pad: a new tab on the same pad URL gets it', async () => {
            const {bg, setProblem, problemOf} = padSetup();
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
            await setProblem(1, 'Two sum');
            bg.onTabRemoved(1);
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 2, PAD);
            expect(await problemOf(2)).toBe('Two sum');
        });

        it('pads that differ only by hash keep separate problems', async () => {
            const {bg, setProblem, problemOf} = padSetup();
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, 'https://rustpad.io/#abc');
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 2, 'https://rustpad.io/#def');
            await setProblem(1, 'A');
            await setProblem(2, 'B');
            expect(await problemOf(1)).toBe('A');
            expect(await problemOf(2)).toBe('B');
        });

        it('a tab that navigates to another pad shows that pad\'s problem', async () => {
            const {bg, setProblem, problemOf} = padSetup();
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, 'https://rustpad.io/#abc');
            await setProblem(1, 'A');
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(2)}, 1, 'https://rustpad.io/#def');
            expect(await problemOf(1)).toBe('');
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(3)}, 1, 'https://rustpad.io/#abc');
            expect(await problemOf(1)).toBe('A');
        });

        it('text typed before the pad URL is known is kept and saved when it arrives', async () => {
            const {bg, pads, setProblem, problemOf} = padSetup();
            await setProblem(1, 'Typed early');
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
            await flush();
            expect(await problemOf(1)).toBe('Typed early');
            expect(pads.get(PAD)).toEqual({problem: 'Typed early'});
        });

        it('text typed before the pad URL is known wins over an existing record without overwriting it', async () => {
            const {bg, pads, setProblem, problemOf} = padSetup();
            pads.set(PAD, {problem: 'Stored'});
            await setProblem(1, 'Typed early');
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
            await flush();
            expect(await problemOf(1)).toBe('Typed early');
            expect(pads.get(PAD)).toEqual({problem: 'Stored'});
        });

        it('the interview clock starts with the first review and resets when the tab moves to another pad', async () => {
            const pads = new Map<string, PadRecord>();
            let clockMs = 5000;
            const bg = createBackground({
                store: new TabStore(),
                getSettings: async () => ({...DEFAULT_SETTINGS, apiKeys: {'https://api.openai.com': 'k'}}),
                reviewCode: vi.fn(async (s: Snapshot) => review(s.versionId)),
                now: () => clockMs,
                loadPad: async url => pads.get(url),
            });
            const subscribe = async () => {
                const p = fakePort();
                bg.onPanelConnect(p.port);
                p.send({kind: 'subscribe', tabId: 1});
                await flush();
                return p;
            };

            const startedAt = (p: ReturnType<typeof fakePort>) => p.sent.at(-1)!.state.clockStartedAt;

            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, 'https://rustpad.io/#abc');
            const p = await subscribe();
            expect(startedAt(p)).toBeNull();
            p.send({kind: 'analyze'});
            await flush();
            expect(startedAt(p)).toBe(5000);
            clockMs = 9000;
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(2)}, 1, 'https://rustpad.io/#abc');
            expect(startedAt(await subscribe())).toBe(5000); // Same pad: kept
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(3)}, 1, 'https://rustpad.io/#def');
            expect(startedAt(await subscribe())).toBeNull();
        });

        it('moving the tab to another pad starts over: the old pad\'s review and timeline do not carry over', async () => {
            const bg = createBackground({
                store: new TabStore(),
                getSettings: async () => ({...DEFAULT_SETTINGS, apiKeys: {'https://api.openai.com': 'k'}}),
                reviewCode: vi.fn(async (s: Snapshot) => review(s.versionId)),
                loadPad: async () => undefined,
            });
            const p = fakePort();
            bg.onPanelConnect(p.port);
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, 'https://rustpad.io/#abc');
            p.send({kind: 'subscribe', tabId: 1});
            await flush();
            p.send({kind: 'analyze'});
            await flush();
            expect(p.sent.at(-1)!.state).toMatchObject({status: 'ready', timeline: [{seq: 1}]});
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(2)}, 1, 'https://rustpad.io/#def');
            expect(p.sent.at(-1)!.state).toMatchObject({review: null, timeline: [], clockStartedAt: null});
        });

        it('removing a tab keeps its pad\'s problem', async () => {
            const {bg, pads, setProblem} = padSetup();
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
            await setProblem(1, 'Two sum');
            bg.onTabRemoved(1);
            await flush();
            expect(pads.get(PAD)).toEqual({problem: 'Two sum'});
        });
    });

    describe('question packs', () => {
        const PAD = 'https://rustpad.io/#abc';
        const pack: Pack = {
            id: 'p1', title: 'Top k', problem: 'Return the k most frequent.', reference: 'heap', pitfalls: [], hints: ['Count first'], scoring: '', questions: ['Why a heap?'],
        };
        const other: Pack = {
            ...pack, id: 'p2', title: 'Cycle', problem: 'Detect a cycle.',
        };

        // One storage stub (pads, tabs, packs) shared by every worker booted over it, as after a restart.
        const makeRc = () => vi.fn(async (s: Snapshot, _ctx?: unknown) => review(s.versionId));
        function packSetup(o: {autoAnalyze?: boolean; rc?: ReturnType<typeof makeRc>} = {}) {
            const pads = new Map<string, PadRecord>();
            const tabs = new Map<number, unknown>();
            const packs: Pack[] = [pack, other];
            const rc = o.rc ?? makeRc();
            const history = {
                snapshot: vi.fn(async () => {}),
                review: vi.fn(async () => {}),
                startSession: vi.fn(async () => {}),
                prune: vi.fn(async () => {}),
                forgetTab: vi.fn(),
            };
            const timers: Array<{run: () => void; isCleared: boolean}> = [];
            const clock = {now: 1_000_000};
            const boot = (getPacks = async () => [...packs]) => createBackground({
                now: () => clock.now,
                store: new TabStore(),
                getSettings: async () => ({...DEFAULT_SETTINGS, autoAnalyze: o.autoAnalyze ?? false, apiKeys: {'https://api.openai.com': 'k'}}),
                reviewCode: rc,
                history,
                setTimeout(run) {
                    timers.push({run, isCleared: false});
                    return timers.length - 1;
                },
                clearTimeout(h) {
                    timers[h as number].isCleared = true;
                },
                getPacks,
                loadPad: async url => pads.get(url),
                async savePad(url, rec) {
                    pads.set(url, rec);
                },
                loadTab: async id => tabs.get(id) as never,
                async saveTab(id, rec) {
                    // eslint-disable-next-line unicorn/prefer-structured-clone -- deliberately a JSON round trip, standing in for persisting to storage
                    tabs.set(id, JSON.parse(JSON.stringify(rec)));
                },
            });
            const subscribe = async (bg: ReturnType<typeof boot>, tabId: number) => {
                const p = fakePort();
                bg.onPanelConnect(p.port);
                p.send({kind: 'subscribe', tabId});
                await flush();
                return p;
            };

            return {
                boot, subscribe, pads, packs, rc, history, timers, clock,
            };
        }

        describe('switching questions', () => {
            const reviewed = async (o: Parameters<typeof packSetup>[0] = {}) => {
                const t = packSetup(o);
                const bg = t.boot();
                await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
                const p = await t.subscribe(bg, 1);
                p.send({kind: 'set-pack', packId: 'p1'});
                await flush();
                p.send({kind: 'analyze'});
                await flush();
                await flush();
                expect(p.sent.at(-1)!.state.timeline).toHaveLength(1);
                return {...t, bg, p};
            };

            it('another question clears the tab\'s reviews and starts a new History session from the current code', async () => {
                const {p, history} = await reviewed();
                p.send({kind: 'set-pack', packId: 'p2'});
                await flush();
                const st = p.sent.at(-1)!.state;
                expect(st.problem).toBe('Detect a cycle.');
                expect([st.review, st.error, st.changes, st.totalUsage, st.clockStartedAt]).toEqual([null, null, null, null, null]);
                expect([st.timeline, st.asked]).toEqual([[], []]);
                expect(st.snapshot).toEqual(snap(1));
                expect(history.startSession).toHaveBeenCalledWith(1, snap(1), {padUrl: PAD, problem: 'Detect a cycle.'});
            });

            it('None or the same question again keeps the reviews and the History session', async () => {
                const {p, history} = await reviewed();
                p.send({kind: 'set-pack', packId: 'p1'});
                await flush();
                p.send({kind: 'set-pack', packId: null});
                await flush();
                expect(p.sent.at(-1)!.state.timeline).toHaveLength(1);
                expect(history.startSession).not.toHaveBeenCalled();
            });

            it('the first pick, before any review, starts no new History session', async () => {
                const t = packSetup();
                const bg = t.boot();
                await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
                const p = await t.subscribe(bg, 1);
                p.send({kind: 'set-pack', packId: 'p1'});
                await flush();
                expect(t.history.startSession).not.toHaveBeenCalled();
            });

            it('a review still running for the old question is dropped', async () => {
                let resolve!: (r: Review) => void;
                const rc = makeRc();
                const {p, history} = await reviewed({rc});
                // eslint-disable-next-line unicorn/prefer-promise-with-resolvers -- Promise.withResolvers is past this project's TypeScript lib
                rc.mockImplementationOnce(async () => new Promise<Review>(r => {
                    resolve = r;
                }));
                p.send({kind: 'analyze'});
                await flush();
                expect(p.sent.at(-1)!.state.status).toBe('analyzing');
                p.send({kind: 'set-pack', packId: 'p2'});
                await flush();
                resolve(review(1));
                await flush();
                const st = p.sent.at(-1)!.state;
                expect([st.status, st.review]).toEqual(['ready', null]);
                expect(history.review).toHaveBeenCalledTimes(1); // Only the first question's review
            });

            it('with auto-analyze on, the code is reviewed again for the new question', async () => {
                const {
                    p, rc, timers, clock,
                } = await reviewed({autoAnalyze: true});
                const before = rc.mock.calls.length;
                p.send({kind: 'set-pack', packId: 'p2'});
                await flush();
                clock.now += AUTO_SPACING_MS; // Past the spacing between two automatic starts
                const due = timers.filter(t => !t.isCleared);
                for (const timer of due) {
                    timer.isCleared = true;
                    timer.run();
                }

                await flush();
                await flush();
                expect(rc.mock.calls.length).toBe(before + 1);
                expect(rc.mock.calls.at(-1)![1]).toMatchObject({problem: 'Detect a cycle.', previousQuestions: []});
            });
        });

        it('set-pack stores the pack in the tab and the pad record and sets the problem to the pack\'s', async () => {
            const {boot, subscribe, pads} = packSetup();
            const bg = boot();
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
            const p = await subscribe(bg, 1);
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
            const {boot, subscribe, rc} = packSetup();
            const bg = boot();
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
            const p = await subscribe(bg, 1);
            p.send({kind: 'set-pack', packId: 'p1'});
            await flush();
            p.send({kind: 'analyze'});
            await flush();
            expect(rc).toHaveBeenCalledWith(snap(1), {problem: 'Return the k most frequent.', previousQuestions: [], pack}, expect.anything());
        });

        it('a new tab on the same pad URL gets the pack back', async () => {
            const {boot, subscribe} = packSetup();
            const bg = boot();
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
            const chooser = await subscribe(bg, 1);
            chooser.send({kind: 'set-pack', packId: 'p1'});
            await flush();
            bg.onTabRemoved(1);
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 2, PAD);
            const later = await subscribe(bg, 2);
            const st = later.sent.at(-1)!.state;
            expect(st.pack).toEqual(pack);
            expect(st.problem).toBe('Return the k most frequent.');
        });

        it('a pack deleted from storage reads as null, in the state and in the review', async () => {
            const {
                boot, subscribe, packs, rc,
            } = packSetup();
            const bg = boot();
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
            const chooser = await subscribe(bg, 1);
            chooser.send({kind: 'set-pack', packId: 'p1'});
            await flush();
            packs.length = 0;
            const p = await subscribe(bg, 1);
            expect(p.sent.at(-1)!.state.pack).toBeNull();
            p.send({kind: 'analyze'});
            await flush();
            expect((rc.mock.calls[0] as any)[1].pack).toBeNull();
        });

        it('choosing a pack that is no longer stored changes nothing', async () => {
            const {boot, subscribe, pads} = packSetup();
            const bg = boot();
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
            const p = await subscribe(bg, 1);
            p.send({kind: 'set-pack', packId: 'gone'});
            await flush();
            expect(p.sent.at(-1)!.state.pack).toBeNull();
            expect(pads.has(PAD)).toBe(false);
        });

        it('the tab shows as analyzing while the packs are read, so a new snapshot starts no second review', async () => {
            const pending: Array<(packs: Pack[]) => void> = [];
            const rc = vi.fn(async (s: Snapshot) => review(s.versionId));
            const bg = createBackground({
                store: new TabStore(),
                getSettings: async () => ({...DEFAULT_SETTINGS, autoAnalyze: true, apiKeys: {'https://api.openai.com': 'k'}}),
                reviewCode: rc,
                getPacks: async () => new Promise<Pack[]>(resolve => {
                    pending.push(resolve);
                }),
                setTimeout: () => 0,
                clearTimeout() {},
            });
            const p = fakePort();
            bg.onPanelConnect(p.port);
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
            p.send({kind: 'subscribe', tabId: 1}); // Arms the pad tab at once
            await flush();
            p.send({kind: 'analyze'});
            await flush();
            await bg.onRelayMessage({kind: 'snapshot', snapshot: {...snap(2), code: 'x = 2'}}, 1, PAD);
            await flush();
            for (const resolve of pending) {
                resolve([pack]);
            }

            await flush();
            expect(rc).toHaveBeenCalledTimes(1);
        });

        it('a pack deleted while the panel is open disappears from it', async () => {
            const {boot, subscribe, packs} = packSetup();
            const bg = boot();
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, PAD);
            const p = await subscribe(bg, 1);
            p.send({kind: 'set-pack', packId: 'p1'});
            await flush();
            expect(p.sent.at(-1)!.state.pack).toEqual(pack);
            packs.length = 0;
            await bg.onPacksChanged();
            expect(p.sent.at(-1)!.state.pack).toBeNull();
        });

        it('after a restart, the panel never sees the pack as none while the packs load', async () => {
            const {boot, subscribe} = packSetup();
            const first = boot();
            await first.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 5, PAD);
            const chooser = await subscribe(first, 5);
            chooser.send({kind: 'set-pack', packId: 'p1'});
            await flush();
            const pending: Array<(packs: Pack[]) => void> = [];
            const second = boot(async () => new Promise<Pack[]>(resolve => {
                pending.push(resolve);
            }));
            const p = await subscribe(second, 5);
            await second.onRelayMessage({kind: 'snapshot', snapshot: snap(2)}, 5, PAD); // Pushes while the packs are loading
            for (const resolve of pending) {
                resolve([pack]);
            }

            await flush();
            expect(p.sent.length).toBeGreaterThan(0);
            expect(p.sent.map(m => m.state.pack?.id ?? null)).toEqual(p.sent.map(() => 'p1'));
        });

        it('a worker restart hydrates the tab\'s pack', async () => {
            const {boot, subscribe, pads} = packSetup();
            const first = boot();
            await first.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 5, PAD);
            const chooser = await subscribe(first, 5);
            chooser.send({kind: 'set-pack', packId: 'p1'});
            await flush();
            pads.clear(); // Only the persisted tab can bring the pack back
            const restarted = await subscribe(boot(), 5);
            expect(restarted.sent.at(-1)!.state.pack).toEqual(pack);
        });
    });

    describe('worker restart (state persisted in session storage)', () => {
    // Two createBackground instances over one storage stub = the worker was killed and restarted.
        const boot = (data: Map<string, unknown>, rc = vi.fn(async (s: Snapshot) => review(s.versionId))) =>
            createBackground({
                store: new TabStore(),
                getSettings: async () => ({...DEFAULT_SETTINGS, apiKeys: {'https://api.openai.com': 'k'}}),

                reviewCode: rc,
                loadTab: async id => data.get(`tab:${id}`) as never,
                async saveTab(id, rec) {
                    // eslint-disable-next-line unicorn/prefer-structured-clone -- deliberately a JSON round trip, standing in for persisting to storage
                    data.set(`tab:${id}`, JSON.parse(JSON.stringify(rec)));
                },
                async removeTab(id) {
                    data.delete(`tab:${id}`);
                },
            });
        const subscribe = async (bg: ReturnType<typeof boot>, tabId: number) => {
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId});
            await flush();
            return p;
        };

        it('the armed flag survives a restart; a record without it is not armed', async () => {
            const data = new Map<string, unknown>();
            const first = boot(data);
            await first.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 5);
            await first.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 6);
            await subscribe(first, 5);
            const record = (id: number) => data.get(`tab:${id}`) as {isArmed?: boolean};
            expect(record(5).isArmed).toBe(true);
            delete record(6).isArmed; // As written by an older version
            const rc = vi.fn(async (s: Snapshot) => review(s.versionId));
            const history = {
                snapshot: vi.fn(async (_tabId: number) => {}), startSession: vi.fn(async () => {}), review: vi.fn(async () => {}), forgetTab: vi.fn(),
            };
            const second = createBackground({
                store: new TabStore(),
                getSettings: async () => ({...DEFAULT_SETTINGS, autoAnalyze: true, apiKeys: {'https://api.openai.com': 'k'}}),
                reviewCode: rc,
                loadTab: async id => data.get(`tab:${id}`) as never,
                history,
            });
            await second.onRelayMessage({kind: 'snapshot', snapshot: snap(2)}, 6);
            await second.onRelayMessage({kind: 'snapshot', snapshot: snap(2)}, 5);
            await flush();
            // Only the armed tab is still recorded; neither is reviewed until a panel shows it again.
            expect(history.snapshot.mock.calls.map(c => c[0])).toEqual([5]);
            expect(rc).not.toHaveBeenCalled();
            await subscribe(second, 5);
            expect(rc).toHaveBeenCalledTimes(1);
        });

        it('a tab removed while its record loads is not re-created or persisted by a panel subscribe', async () => {
            let release: () => void = () => {};
            // eslint-disable-next-line unicorn/prefer-promise-with-resolvers -- not in the project's TypeScript lib
            const gate = new Promise<void>(resolve => {
                release = resolve;
            });
            const saveTab = vi.fn(async () => {});
            const bg = createBackground({
                store: new TabStore(),
                getSettings: async () => ({...DEFAULT_SETTINGS}),
                reviewCode: vi.fn() as never,
                async loadTab() {
                    await gate;
                    return {
                        snapshot: snap(1), noEditor: false, review: null, error: null,
                    };
                },
                saveTab,
            });
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 5});
            bg.onTabRemoved(5);
            release();
            await flush();
            expect(saveTab).not.toHaveBeenCalled();
            expect(p.sent).toEqual([]);
        });

        it('a fresh worker shows the previous review and snapshot, and Analyze needs no new snapshot', async () => {
            const data = new Map<string, unknown>();
            const first = boot(data);
            await first.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 5);
            const p1 = await subscribe(first, 5);
            p1.send({kind: 'analyze'});
            await flush();
            expect(p1.sent.at(-1)!.state.review?.reviewedVersionId).toBe(1);

            const rc2 = vi.fn(async (s: Snapshot) => review(s.versionId));
            const second = boot(data, rc2);
            const p2 = await subscribe(second, 5);
            const st = p2.sent.at(-1)!.state;
            expect(st.status).toBe('ready');
            expect(st.review?.reviewedVersionId).toBe(1);
            expect(st.snapshot?.versionId).toBe(1);
            p2.send({kind: 'analyze'});
            await flush();
            expect(rc2).toHaveBeenCalledTimes(1);
            expect(p2.sent.at(-1)!.state.status).toBe('ready');
        });

        it('ticks, the timeline and the pad URL survive a restart; a tick is pushed to the panel and persisted', async () => {
            const data = new Map<string, unknown>();
            const withQuestion = vi.fn(async (s: Snapshot) => ({...review(s.versionId), questions: [{question: 'Why?', why: '', lines: []}]}));
            const first = boot(data, withQuestion);
            await first.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 5, 'https://rustpad.io/#pad');
            const p1 = await subscribe(first, 5);
            p1.send({kind: 'analyze'});
            await flush();
            p1.send({kind: 'ask', question: 'Why?', asked: true});
            await flush();
            expect(p1.sent.at(-1)!.state.asked).toEqual(['Why?']);
            p1.send({kind: 'ask', question: 'Not asked by this review', asked: true});
            await flush();
            expect(p1.sent.at(-1)!.state.asked).toEqual(['Why?']);
            const port = await subscribe(boot(data), 5);
            const st = port.sent.at(-1)!.state;
            expect(st.asked).toEqual(['Why?']);
            expect(st.timeline.map(entry => entry.seq)).toEqual([1]);
            expect(st.padUrl).toBe('https://rustpad.io/#pad');
        });

        it('a new snapshot after restart keeps the old review and marks it stale', async () => {
            const data = new Map<string, unknown>();
            const first = boot(data);
            await first.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 5);
            const p1 = await subscribe(first, 5);
            p1.send({kind: 'analyze'});
            await flush();
            const second = boot(data);
            await second.onRelayMessage({kind: 'snapshot', snapshot: snap(2)}, 5);
            const port = await subscribe(second, 5);
            const st = port.sent.at(-1)!.state;
            expect(st.stale).toBe(true);
            expect(st.review?.reviewedVersionId).toBe(1);
        });

        it('a request that died with the worker does not leave the tab analyzing', async () => {
            const data = new Map<string, unknown>();
            const hang = vi.fn(() => new Promise(() => {}));
            const first = boot(data, hang as never);
            await first.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 5);
            const p1 = await subscribe(first, 5);
            p1.send({kind: 'analyze'});
            await flush();
            expect(p1.sent.at(-1)!.state.status).toBe('analyzing');
            const port = await subscribe(boot(data), 5);
            const st = port.sent.at(-1)!.state;
            expect(st.status).toBe('ready');
        });

        it('tab removal deletes the persisted record', async () => {
            const data = new Map<string, unknown>();
            const bg = boot(data);
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 5);
            expect(data.has('tab:5')).toBe(true);
            bg.onTabRemoved(5);
            await flush();
            expect(data.has('tab:5')).toBe(false);
        });
    });

    describe('auto-analyze (after a 4 s pause, at most one start per 10 s, a 30 s cap while typing)', () => {
        // Real timers of the worker (setTimeout/Date.now) run on vitest's fake clock; setImmediate stays real for flush().
        type Rc = (s: Snapshot) => Promise<Review | ReviewError>;
        const code = (versionId: number, text: string): Snapshot => ({
            code: text, language: 'python', versionId, capturedAt: 0,
        });
        const reviewOf = (s: Snapshot): Review => ({...review(s.versionId), reviewedCode: s.code});
        // `isOpened`: a side panel was opened on tab 1 first (only then is a tab reviewed automatically).
        function clock(settings: Partial<Settings> = {}, impl: Rc = async s => reviewOf(s), isOpened = true) {
            vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
            vi.setSystemTime(0);
            const cfg: Settings = {
                ...DEFAULT_SETTINGS, autoAnalyze: true, apiKeys: {'https://api.openai.com': 'k'}, ...settings,
            };
            const starts: Array<{at: number; code: string}> = [];
            let running = 0;
            let maxRunning = 0;
            const rc = vi.fn(async (s: Snapshot) => {
                starts.push({at: Date.now(), code: s.code});
                running++;
                maxRunning = Math.max(maxRunning, running);
                try {
                    return await impl(s);
                } finally {
                    running--;
                }
            });
            const store = new TabStore();
            const bg = createBackground({store, getSettings: async () => cfg, reviewCode: rc});
            const open = async (tabId: number) => {
                const p = fakePort();
                bg.onPanelConnect(p.port);
                p.send({kind: 'subscribe', tabId});
                await flush();
                return p;
            };

            const opened = isOpened ? open(1) : Promise.resolve();
            const edit = async (v: number, text: string, tabId = 1) => {
                await opened;
                await bg.onRelayMessage({kind: 'snapshot', snapshot: code(v, text)}, tabId);
            };

            const advance = async (ms: number) => {
                await vi.advanceTimersByTimeAsync(ms);
                await flush();
            };

            const change = async (patch: Partial<Settings>) => {
                const before = {...cfg};
                Object.assign(cfg, patch);
                await bg.onSettingsChanged(before, {...cfg});
                await flush();
            };

            return {
                bg, store, rc, starts, edit, open, advance, change, maxRunning: () => maxRunning,
            };
        }

        const slow = (ms: number): Rc => async s => new Promise(resolve => {
            setTimeout(() => {
                resolve(reviewOf(s));
            }, ms);
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it('typing without a 4 s pause still gets a review once a change has waited 30 s', async () => {
            const {starts, edit, advance} = clock();
            for (let i = 1; i <= 20; i++) { // A snapshot every 3 s, as the bridge posts them while the candidate types
                // eslint-disable-next-line no-await-in-loop -- each step happens at its own time, in order
                await edit(i, `x = ${i}`);
                // eslint-disable-next-line no-await-in-loop -- same
                await advance(3000);
            }

            // The first snapshot at once; then the change at 3 s is reviewed at 3 + 30 s, with the code of that moment.
            expect(starts).toEqual([{at: 0, code: 'x = 1'}, {at: 33_000, code: 'x = 11'}]);
        });

        it('the first snapshot of a tab (a pad just opened) starts a review right away', async () => {
            const {starts, edit} = clock();
            await edit(1, 'a');
            await flush();
            expect(starts).toEqual([{at: 0, code: 'a'}]);
        });

        it('a change is reviewed once the code has been unchanged for 4 s, at most every 10 s', async () => {
            const {starts, edit, advance} = clock();
            await edit(1, 'a'); // Start at 0
            await advance(1000);
            await edit(2, 'b'); // Settled at 5 s, but no sooner than 10 s after the last start
            await advance(8999);
            expect(starts).toHaveLength(1);
            await advance(1);
            expect(starts.at(-1)).toEqual({at: 10_000, code: 'b'});
            await advance(2000);
            await edit(3, 'c'); // At 12 s
            await advance(7000);
            await edit(4, 'd'); // At 19 s: the pause now ends at 23 s
            await advance(3999);
            expect(starts).toHaveLength(2);
            await advance(1);
            expect(starts.at(-1)).toEqual({at: 23_000, code: 'd'});
        });

        it('a burst of changes is reviewed once, after it stops, with the final code', async () => {
            const {
                starts, edit, advance, store,
            } = clock();
            for (let i = 0; i < 12; i++) { // A change every second, 0..11 s
                // eslint-disable-next-line no-await-in-loop -- each step happens at its own time, in order
                await edit(i + 1, `v${i}`);
                // eslint-disable-next-line no-await-in-loop -- same
                await advance(1000);
            }

            await advance(20_000);
            expect(starts).toEqual([{at: 0, code: 'v0'}, {at: 15_000, code: 'v11'}]); // 11 s + the 4 s pause
            expect(store.state(1, []).stale).toBe(false);
        });

        it('changes during an in-flight review start the next one after it, never two at once', async () => {
            const {
                starts, edit, advance, maxRunning,
            } = clock({}, slow(8000));
            await edit(1, 'a');
            await advance(1000);
            await edit(2, 'b');
            await advance(1000);
            await edit(3, 'c');
            await advance(6000); // The first finishes at 8 s; the next waits for the 10 s spacing
            expect(starts).toHaveLength(1);
            await advance(2000);
            expect(starts).toEqual([{at: 0, code: 'a'}, {at: 10_000, code: 'c'}]);
            await advance(30_000);
            expect(starts).toHaveLength(2);
            expect(maxRunning()).toBe(1);
        });

        it('code identical to the reviewed (or in-flight) code is skipped', async () => {
            const {
                starts, edit, advance, store,
            } = clock({}, slow(1000));
            await edit(1, 'a');
            await advance(500);
            await edit(2, 'a'); // New version, same text, while in flight
            await advance(10_000);
            await edit(3, 'a'); // And again after it finished
            await advance(10_000);
            expect(starts).toHaveLength(1);
            expect(store.state(1, []).stale).toBe(false);
        });

        it('an empty pad is not reviewed', async () => {
            const {starts, edit, advance} = clock();
            await edit(1, '  \n');
            await advance(10_000);
            expect(starts).toHaveLength(0);
        });

        it('auto off: changes start nothing and arm no timer', async () => {
            const {starts, edit, advance} = clock({autoAnalyze: false});
            await edit(1, 'a');
            await edit(2, 'b');
            expect(vi.getTimerCount()).toBe(0);
            await advance(30_000);
            expect(starts).toHaveLength(0);
        });

        it('a manual Analyze counts as a start for the spacing', async () => {
            const {
                bg, starts, edit, advance,
            } = clock();
            await edit(1, 'a'); // Auto start at 0
            await advance(3000);
            await edit(2, 'b'); // Pending until 10 s
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 1});
            await flush();
            p.send({kind: 'analyze'}); // Manual at 3 s reviews 'b' at once and cancels the pending start
            await advance(1000);
            await edit(3, 'c'); // At 4 s: next auto start no earlier than 3 + 10 = 13 s
            await advance(8999);
            expect(starts.map(s => s.at)).toEqual([0, 3000]);
            await advance(1);
            expect(starts).toEqual([{at: 0, code: 'a'}, {at: 3000, code: 'b'}, {at: 13_000, code: 'c'}]);
        });

        it('a failed auto review is not retried for the same code; the next change retries', async () => {
            const {starts, edit, advance} = clock({}, async () => ({kind: 'rate-limit', message: 'slow down'}));
            await edit(1, 'a');
            await advance(60_000);
            expect(starts).toHaveLength(1);
            await edit(2, 'a'); // Same text again: still backed off
            await advance(10_000);
            expect(starts).toHaveLength(1);
            await edit(3, 'b');
            await advance(4000); // After the pause
            expect(starts.map(s => s.code)).toEqual(['a', 'b']);
            await advance(60_000);
            expect(starts).toHaveLength(2);
        });

        it('turning auto-analyze on reviews tabs whose code is not reviewed yet; turning it off cancels pending starts', async () => {
            const {
                starts, edit, open, advance, change,
            } = clock({autoAnalyze: false});
            await open(2);
            await edit(1, 'a', 1);
            await edit(1, 'b', 2);
            await change({autoAnalyze: true});
            expect(starts.map(s => s.code).sort()).toEqual(['a', 'b']);
            await edit(2, 'a2', 1); // Pending until 10 s
            await change({autoAnalyze: false});
            expect(vi.getTimerCount()).toBe(0);
            await advance(30_000);
            expect(starts).toHaveLength(2);
            // Unrelated changes and a repeated "off" start nothing
            await change({model: 'other'});
            await change({autoAnalyze: false});
            expect(starts).toHaveLength(2);
        });

        it('tab removal clears its pending start', async () => {
            const {
                bg, starts, edit, advance,
            } = clock();
            await edit(1, 'a');
            await edit(2, 'b');
            bg.onTabRemoved(1);
            await advance(30_000);
            expect(starts).toHaveLength(1);
        });

        it('a tab no panel was opened on is never reviewed automatically', async () => {
            const {
                starts, edit, advance,
            } = clock({}, undefined, false);
            await edit(1, 'a');
            await edit(2, 'b');
            await advance(30_000);
            expect(starts).toHaveLength(0);
            expect(vi.getTimerCount()).toBe(0);
        });

        it('reviews pause while no panel shows the tab, and resume with the latest code when one does', async () => {
            const {
                starts, edit, open, advance,
            } = clock({}, undefined, false);
            await edit(1, 'a');
            await advance(10_000);
            expect(starts).toHaveLength(0);
            const p = await open(1); // Arming reviews what the interviewer now sees
            expect(starts.map(s => s.code)).toEqual(['a']);
            await edit(2, 'b'); // Due at 20 s
            p.disconnect(); // Panel closed (or another tab shown): the pending review is cancelled
            await edit(3, 'c');
            await advance(60_000);
            expect(starts.map(s => s.code)).toEqual(['a']);
            await open(1); // Back on the tab: the latest code at once (the spacing has long passed)
            expect(starts.map(s => s.code)).toEqual(['a', 'c']);
        });

        it('switching the panel to another tab pauses the first tab\'s reviews', async () => {
            const {
                bg, starts, edit, advance,
            } = clock({}, undefined, false);
            const p = fakePort();
            bg.onPanelConnect(p.port);
            await edit(1, 'a', 1);
            await edit(1, 'x', 2);
            p.send({kind: 'subscribe', tabId: 1});
            await flush();
            expect(starts.map(s => s.code)).toEqual(['a']);
            await edit(2, 'b', 1); // Due at 10 s
            p.send({kind: 'subscribe', tabId: 2}); // The interviewer switched tabs
            await flush();
            await advance(60_000);
            expect(starts.map(s => s.code).sort()).toEqual(['a', 'x']); // Tab 2 reviewed, tab 1's change waits
            p.send({kind: 'subscribe', tabId: 1});
            await flush();
            expect(starts.map(s => s.code).sort()).toEqual(['a', 'b', 'x']);
        });

        it('a panel on a tab that is no pad does not arm it', async () => {
            const {
                store, starts, open, advance,
            } = clock({}, undefined, false);
            await open(5); // The panel follows the active tab, e.g. a mail tab with no editor
            expect(store.isArmed(5)).toBe(false);
            await advance(30_000);
            expect(starts).toHaveLength(0);
            expect(store.has(5)).toBe(false);
        });

        it('a tab that loads a pad while its panel is connected is armed and reviewed', async () => {
            const {
                store, starts, edit, open, advance,
            } = clock({}, undefined, false);
            await open(5);
            await edit(1, 'a', 5);
            expect(store.isArmed(5)).toBe(true);
            await advance(5000);
            expect(starts.map(s => s.code)).toEqual(['a']);
        });

        it('a pad tab a panel subscribes to is armed', async () => {
            const {
                store, starts, edit, open,
            } = clock({}, undefined, false);
            await edit(1, 'a', 6);
            expect(store.isArmed(6)).toBe(false);
            await open(6);
            expect(store.isArmed(6)).toBe(true);
            expect(starts.map(s => s.code)).toEqual(['a']);
        });

        it('the armed flag is cleared when the tab is removed, and kept across a pad change', async () => {
            const {
                bg, store, starts, edit, open, advance,
            } = clock();
            await open(1);
            await bg.onRelayMessage({kind: 'snapshot', snapshot: code(1, 'a')}, 1, 'https://rustpad.io/#one');
            await bg.onRelayMessage({kind: 'snapshot', snapshot: code(2, 'b')}, 1, 'https://rustpad.io/#two');
            expect(store.isArmed(1)).toBe(true);
            bg.onTabRemoved(1);
            expect(store.isArmed(1)).toBe(false);
            starts.length = 0;
            await edit(3, 'c', 1); // The panel was subscribed to the old tab record only
            await advance(30_000);
            expect(store.isArmed(1)).toBe(false);
        });

        it('turning auto-analyze on does not review tabs no panel was opened on', async () => {
            const {
                starts, edit, advance, change,
            } = clock({autoAnalyze: false}, undefined, false);
            await edit(1, 'a');
            await change({autoAnalyze: true});
            await advance(30_000);
            expect(starts).toHaveLength(0);
        });

        it('marks a review as automatic or manual while it runs', async () => {
            const {bg, edit, advance} = clock({}, async s => reviewOf(s));
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 1});
            await flush();
            await edit(1, 'a');
            await flush();
            await edit(2, 'b');
            // The first state that shows the review running, since the last reset.
            const running = () => p.sent.find(m => m.state.progress)?.state.progress;
            p.sent.length = 0;
            await advance(10_000);
            expect(running()).toMatchObject({isAuto: true});
            p.sent.length = 0;
            p.send({kind: 'analyze'});
            await flush();
            expect(running()).toMatchObject({isAuto: false});
        });

        it('tells the panel whether the change will be reviewed automatically', async () => {
            let isFailing = false;
            const {
                bg, edit, advance, change,
            } = clock({}, async s => isFailing ? {kind: 'network', message: 'x'} : reviewOf(s));
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 1});
            await flush();
            await edit(1, 'a');
            await flush();
            expect(p.sent.at(-1)!.state).toMatchObject({stale: false, auto: 'on'});
            await edit(2, 'b'); // Pending until 10 s
            expect(p.sent.at(-1)!.state).toMatchObject({status: 'ready', stale: true, auto: 'on'});
            isFailing = true;
            await advance(10_000);
            expect(p.sent.at(-1)!.state).toMatchObject({status: 'error', stale: true, auto: 'backed-off'});
            await change({autoAnalyze: false});
            await edit(3, 'c');
            expect(p.sent.at(-1)!.state).toMatchObject({stale: true, auto: 'off'});
        });
    });

    describe('fix round 1', () => {
        it('getSettings rejecting yields an error state, not stuck analyzing', async () => {
            const store = new TabStore();
            const bg = createBackground({
                store,
                async getSettings() {
                    throw new Error('storage');
                },

                reviewCode: vi.fn() as never,
            });
            store.onSnapshot(1, snap(1));
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 1});
            p.send({kind: 'analyze'});
            await flush();
            expect(p.sent.at(-1)!.state.status).toBe('error');
        });

        it('loadPad rejecting still posts the initial state', async () => {
            const bg = createBackground({
                store: new TabStore(), getSettings: async () => DEFAULT_SETTINGS,
                reviewCode: vi.fn() as never,
                async loadPad() {
                    throw new Error('x');
                },
            });
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 2, 'https://rustpad.io/#x');
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 2});
            await flush();
            expect(p.sent).toHaveLength(1);
        });

        it('loadPad rejecting after a pad change clears the old pad\'s problem and pack and saves nothing under the new key', async () => {
            const pads = new Map<string, PadRecord>([['https://rustpad.io/#a', {problem: 'Old problem'}]]);
            const saved: Array<[string, PadRecord]> = [];
            const bg = createBackground({
                store: new TabStore(), getSettings: async () => DEFAULT_SETTINGS,
                reviewCode: vi.fn() as never,
                async loadPad(url) {
                    if (url.endsWith('#b')) {
                        throw new Error('x');
                    }

                    return pads.get(url);
                },
                async savePad(url, rec) {
                    saved.push([url, rec]);
                },
            });
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 2, 'https://rustpad.io/#a');
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(2)}, 2, 'https://rustpad.io/#b');
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 2});
            await flush();
            const st = p.sent.at(-1)!.state;
            expect(st.problem).toBe('');
            expect(st.pack).toBeNull();
            expect(saved.filter(([url]) => url.endsWith('#b'))).toEqual([]);
        });

        it('tab removed mid-flight is not resurrected, pushed to, or re-reviewed', async () => {
            let release: (r: Review) => void = () => {};
            // eslint-disable-next-line unicorn/prefer-promise-with-resolvers -- tsconfig lib is ES2022, which has no Promise.withResolvers
            const rc = vi.fn(() => new Promise<Review>(resolve => {
                release = resolve;
            }));
            const {bg, store, live} = setup({autoAnalyze: true}, rc);
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 1});
            await flush(); // Auto-analyze started the review
            bg.onTabRemoved(1);
            const n = p.sent.length;
            release(review(1));
            await flush();
            expect(p.sent.length).toBe(n);
            expect(store.has(1)).toBe(false);
            // Timer scheduled while settings were loading must not survive removal
            const pending = bg.onRelayMessage({kind: 'snapshot', snapshot: snap(2)}, 3);
            bg.onTabRemoved(3);
            await pending;
            expect(live()).toHaveLength(0);
            expect(store.has(3)).toBe(false);
            expect(rc).toHaveBeenCalledTimes(1);
        });
    });

    it('clears a stored error before the review resolves', async () => {
        let resolve!: (r: Review) => void;
        // eslint-disable-next-line unicorn/prefer-promise-with-resolvers -- lib is ES2022
        const pending = new Promise<Review>(r => {
            resolve = r;
        });
        const rc = vi.fn()
            .mockResolvedValueOnce({kind: 'no-key', message: 'no key'})
            .mockReturnValueOnce(pending);
        const {bg} = setup({}, rc as never);
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 1});
        p.send({kind: 'analyze'});
        await flush();
        expect(p.sent.at(-1)!.state.error?.kind).toBe('no-key');
        p.send({kind: 'analyze'});
        await flush();
        const last = p.sent.at(-1)!.state;
        expect(last.status).toBe('analyzing');
        expect(last.error).toBeNull();
        resolve(review(1));
        await flush();
    });

    it('pushes state for each reported phase', async () => {
        const rc = vi.fn(async (s: Snapshot, _c: unknown, o: {onPhase?: (p: 'sending' | 'thinking') => void}) => {
            o.onPhase?.('sending');
            o.onPhase?.('thinking');
            return review(s.versionId);
        });
        const {bg} = setup({}, rc as never);
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 1});
        p.send({kind: 'analyze'});
        await flush();
        const phases = p.sent.map(m => m.state.progress?.phase);
        expect(phases).toContain('thinking');
        expect(p.sent.find(m => m.state.progress?.phase === 'thinking')!.state.progress!.reached).toEqual(['sending', 'thinking']);
    });

    describe('highlights', () => {
        const withIssues = (v: number): Review => ({
            ...review(v),
            reviewedCode: 'code',
            reviewedAt: 42,
            issues: [
                {
                    line: 2, endLine: 3, severity: 'error', category: 'bug', message: 'm',
                },
                {
                    line: null, endLine: null, severity: 'info', category: 'style', message: 'n',
                },
            ],
        });
        const items = [{
            start: 2, end: 3, severity: 'error', category: 'bug', message: 'm',
        }];
        const analyzeTab = async (rc: any, settings: Partial<Settings> = {}) => {
            const t = setup(settings, rc);
            await t.bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 5);
            const p = fakePort();
            t.bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 5});
            await flush();
            return {...t, p};
        };

        const ok = () => vi.fn(async (s: Snapshot) => withIssues(s.versionId));

        it('sends highlights after a successful analysis', async () => {
            const t = await analyzeTab(ok());
            t.sendToTab.mockClear();
            t.p.send({kind: 'analyze'});
            await flush();
            expect(t.sendToTab).toHaveBeenCalledWith(5, {
                kind: 'highlights', reviewedCode: 'code', reviewedAt: 42, items,
            });
        });

        it('resends on hello and on subscribe', async () => {
            const t = await analyzeTab(ok());
            t.p.send({kind: 'analyze'});
            await flush();
            t.sendToTab.mockClear();
            await t.bg.onRelayMessage({kind: 'hello'}, 5);
            expect(t.sendToTab.mock.calls).toEqual([[5, {
                kind: 'highlights', reviewedCode: 'code', reviewedAt: 42, items,
            }]]);
            t.sendToTab.mockClear();
            const p2 = fakePort();
            t.bg.onPanelConnect(p2.port);
            p2.send({kind: 'subscribe', tabId: 5});
            await flush();
            expect(t.sendToTab.mock.calls).toEqual([[5, {
                kind: 'highlights', reviewedCode: 'code', reviewedAt: 42, items,
            }]]);
        });

        it('sends empty items when highlightInEditor is false', async () => {
            const t = await analyzeTab(ok(), {highlightInEditor: false});
            t.p.send({kind: 'analyze'});
            await flush();
            expect(t.sendToTab).toHaveBeenLastCalledWith(5, {
                kind: 'highlights', reviewedCode: 'code', reviewedAt: 42, items: [],
            });
        });

        it('turning highlights off in the settings sends to every tab; unrelated changes send nothing', async () => {
            const t = await analyzeTab(ok());
            await t.bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 6);
            t.p.send({kind: 'analyze'});
            await flush();
            t.sendToTab.mockClear();
            await t.change({model: 'other', reasoningEffort: 'high'});
            expect(t.sendToTab).not.toHaveBeenCalled();
            await t.change({highlightInEditor: false});
            const targets = t.sendToTab.mock.calls.map(c => c[0]).sort((a, b) => a - b);
            expect(targets).toEqual([5, 6]);
            for (const c of t.sendToTab.mock.calls) {
                expect(c[1]).toMatchObject({kind: 'highlights', items: []});
            }
        });

        it('a highlights change also reaches open pad tabs the worker does not know (after a restart)', async () => {
            const store = new TabStore();
            const cfg: Settings = {...DEFAULT_SETTINGS};
            const sendToTab = vi.fn(async (tabId: number, _m: WorkerToTab) => {
                if (tabId === 12) {
                    throw new Error('Could not establish connection. Receiving end does not exist.');
                }
            });
            const persisted = {
                snapshot: snap(1), noEditor: false, review: withIssues(1), error: null,
            };
            const bg = createBackground({
                store,
                getSettings: async () => cfg,
                reviewCode: vi.fn(),
                sendToTab,
                loadTab: async tabId => (tabId === 11 ? persisted : undefined),
                queryPadTabs: async () => [5, 11, 12],
            });
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 5});
            await flush();
            sendToTab.mockClear();
            cfg.highlightInEditor = false;
            await bg.onSettingsChanged({...cfg, highlightInEditor: true}, {...cfg});
            const byTab = new Map(sendToTab.mock.calls.map(([id, m]) => [id, m]));
            expect([...byTab.keys()].sort((a, b) => a - b)).toEqual([5, 11, 12]);
            expect(sendToTab).toHaveBeenCalledTimes(3);
            expect(byTab.get(11)).toEqual({
                kind: 'highlights', reviewedCode: 'code', reviewedAt: 42, items: [],
            });
            sendToTab.mockClear();
            cfg.highlightInEditor = true;
            await bg.onSettingsChanged({...cfg, highlightInEditor: false}, {...cfg});
            expect(sendToTab).toHaveBeenCalledWith(11, {
                kind: 'highlights', reviewedCode: 'code', reviewedAt: 42, items,
            });
        });

        it('a highlights change still reaches known tabs when querying open tabs fails', async () => {
            const t = await analyzeTab(ok());
            const bg = createBackground({
                store: t.store,
                getSettings: async () => t.cfg,
                reviewCode: vi.fn(),
                sendToTab: t.sendToTab,
                async queryPadTabs() {
                    throw new Error('no tabs permission');
                },
            });
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 5});
            await flush();
            t.sendToTab.mockClear();
            await bg.onSettingsChanged({highlightInEditor: true}, {highlightInEditor: false});
            expect(t.sendToTab.mock.calls.map(c => c[0])).toEqual([5]);
        });

        it('a first settings save (no old value) is compared against the defaults', async () => {
            const t = await analyzeTab(ok());
            t.sendToTab.mockClear();
            t.cfg.highlightInEditor = false;
            await t.bg.onSettingsChanged(undefined, {...t.cfg});
            expect(t.sendToTab).toHaveBeenCalledWith(5, expect.objectContaining({kind: 'highlights', items: []}));
            t.sendToTab.mockClear();
            await t.bg.onSettingsChanged(undefined, {highlightInEditor: true});
            expect(t.sendToTab).not.toHaveBeenCalled();
        });

        it('forwards reveal to the subscribed tab, tagged with the review the worker holds', async () => {
            const t = await analyzeTab(ok());
            t.p.send({kind: 'analyze'});
            await flush();
            t.sendToTab.mockClear();
            t.p.send({kind: 'reveal', start: 4, end: 6});
            await flush();
            expect(t.sendToTab.mock.calls).toEqual([[5, {
                kind: 'reveal', reviewedAt: 42, start: 4, end: 6,
            }]]);
        });

        it('sends no reveal without a review', async () => {
            const t = await analyzeTab(ok());
            t.sendToTab.mockClear();
            t.p.send({kind: 'reveal', start: 4, end: 6});
            await flush();
            expect(t.sendToTab).not.toHaveBeenCalled();
        });

        describe('hover', () => {
            const reviewed = async (settings: Partial<Settings> = {}) => {
                const t = await analyzeTab(ok(), settings);
                t.p.send({kind: 'analyze'});
                await flush();
                t.sendToTab.mockClear();
                return t;
            };

            it('forwards hover and its clear to the subscribed tab, tagged with the review', async () => {
                const t = await reviewed();
                t.p.send({kind: 'hover', start: 4, end: 6});
                await flush();
                t.p.send({kind: 'hover', start: null});
                await flush();
                expect(t.sendToTab.mock.calls).toEqual([
                    [5, {
                        kind: 'hover', reviewedAt: 42, start: 4, end: 6,
                    }],
                    [5, {kind: 'hover', reviewedAt: 42, start: null}],
                ]);
            });

            it('sends no hover when highlighting in the editor is off', async () => {
                const t = await reviewed({highlightInEditor: false});
                t.p.send({kind: 'hover', start: 4, end: 6});
                await flush();
                expect(t.sendToTab).not.toHaveBeenCalled();
            });

            it('sends no hover without a review', async () => {
                const t = await analyzeTab(ok());
                t.sendToTab.mockClear();
                t.p.send({kind: 'hover', start: 4, end: 6});
                await flush();
                expect(t.sendToTab).not.toHaveBeenCalled();
            });

            it('a clear sent while an earlier hover waits for settings wins (no stale highlight)', async () => {
                const t = await reviewed();
                t.p.send({kind: 'hover', start: 4, end: 6});
                t.p.send({kind: 'hover', start: null});
                await flush();
                expect(t.sendToTab.mock.calls).toEqual([[5, {kind: 'hover', reviewedAt: 42, start: null}]]);
            });

            it('clears the hover when the panel disconnects', async () => {
                const t = await reviewed();
                t.p.send({kind: 'hover', start: 4, end: 6});
                await flush();
                t.sendToTab.mockClear();
                t.p.disconnect();
                await flush();
                expect(t.sendToTab.mock.calls).toEqual([[5, {kind: 'hover', reviewedAt: 42, start: null}]]);
            });

            it('a panel that never hovered sends no clear on disconnect', async () => {
                const t = await reviewed();
                t.p.disconnect();
                await flush();
                expect(t.sendToTab).not.toHaveBeenCalled();
            });

            it('clears the hover on the old tab when the panel switches tabs', async () => {
                const t = await reviewed();
                t.p.send({kind: 'hover', start: 4, end: 6});
                await flush();
                t.sendToTab.mockClear();
                t.p.send({kind: 'subscribe', tabId: 9});
                await flush();
                expect(t.sendToTab).toHaveBeenCalledWith(5, {kind: 'hover', reviewedAt: 42, start: null});
            });
        });

        it('an error result sends nothing new; sendToTab failures are swallowed', async () => {
            const t = await analyzeTab(vi.fn(async () => ({kind: 'network' as const, message: 'x'})));
            t.sendToTab.mockClear();
            t.p.send({kind: 'analyze'});
            await flush();
            expect(t.sendToTab).not.toHaveBeenCalled();
            t.sendToTab.mockRejectedValue(new Error('no relay'));
            await t.bg.onRelayMessage({kind: 'hello'}, 5);
        });
    });
});
