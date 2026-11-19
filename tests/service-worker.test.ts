import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {createBackground, type PortLike} from '../src/background/service-worker.js';
import {TabStore} from '../src/background/store.js';
import {DEFAULT_SETTINGS, originOf, type Settings} from '../src/settings.js';
import type {
    PanelToWorker,
    Review,
    Snapshot,
    WorkerToPanel,
    WorkerToTab,
} from '../src/shared/types.js';

const snap = (versionId: number): Snapshot => ({
    code: 'x = 1', language: 'python', versionId, capturedAt: 0,
});
const review = (v: number): Review => ({
    score: 4, scoreRationale: '', issues: [], questions: [], reviewedCode: '', reviewedVersionId: v, reviewedAt: 0, servedBy: 'm',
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
        const {bg, rc} = setup({model: 'm1', baseUrl: 'https://api.together.ai/v1'});
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(3)}, 7);
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 7});
        await flush();
        expect(p.sent.at(-1)!.state.status).toBe('ready');
        p.send({kind: 'set-problem', text: 'prob'});
        p.send({kind: 'analyze'});
        await flush();
        expect(rc).toHaveBeenCalledWith(snap(3), {problem: 'prob', previousQuestions: []}, {
            apiKey: 'k', model: 'm1', baseUrl: 'https://api.together.ai/v1', reasoningEffort: 'medium', cacheKey: 'cic-tab-7', onPhase: expect.any(Function),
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
            loadProblem: async () => 'saved',
        });
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 2});
        await flush();
        expect(p.sent.at(-1)!.state.problem).toBe('saved');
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

    describe('auto-analyze', () => {
        it('fires after autoIdleMs only when on and version differs', async () => {
            const {bg, rc, live} = setup({autoAnalyze: true, autoIdleMs: 5000});
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
            expect(live()).toHaveLength(1);
            expect(live()[0].ms).toBe(5000);
            live()[0].cb();
            await flush();
            expect(rc).toHaveBeenCalledTimes(1);
            // Same version again: timer fires but nothing to do
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
            live()[0].cb();
            await flush();
            expect(rc).toHaveBeenCalledTimes(1);
        });

        it('does not schedule when autoAnalyze is off', async () => {
            const {bg, live} = setup({autoAnalyze: false});
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
            expect(live()).toHaveLength(0);
        });

        it('a new snapshot resets the timer', async () => {
            const {bg, timers, live} = setup({autoAnalyze: true});
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(2)}, 1);
            expect(timers).toHaveLength(2);
            expect(timers[0].cleared).toBe(true);
            expect(live()).toHaveLength(1);
        });

        it('tab removal clears timer', async () => {
            const {bg, live} = setup({autoAnalyze: true});
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
            bg.onTabRemoved(1);
            expect(live()).toHaveLength(0);
        });

        it('turning auto-analyze on in the settings schedules tabs whose code is not reviewed yet', async () => {
            const {
                bg, live, change, rc, timers,
            } = setup({autoAnalyze: false, autoIdleMs: 5000});
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 2);
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 2});
            p.send({kind: 'analyze'});
            await flush();
            expect(live()).toHaveLength(0);
            await change({autoAnalyze: true});
            expect(live()).toHaveLength(1);
            expect(live()[0].ms).toBe(5000);
            live()[0].cb();
            await flush();
            expect(rc).toHaveBeenCalledTimes(2);
            expect(rc.mock.calls[1][0]).toEqual(snap(1));
            // Unrelated changes and a repeated "on" schedule nothing more
            await change({model: 'other'});
            await change({autoAnalyze: true});
            expect(timers).toHaveLength(1);
        });
    });

    describe('fix round 1', () => {
        it('re-analyzes a newer version typed during an in-flight analysis', async () => {
            let release: (r: Review) => void = () => {};
            const rc = vi.fn(
                (s: Snapshot) => new Promise<Review>(resolve => {
                    if (s.versionId === 5) {
                        release = resolve;
                    } else {
                        resolve(review(s.versionId));
                    }
                }),
            );
            const {bg, timers} = setup({autoAnalyze: true}, rc);
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(5)}, 1);
            timers.at(-1)!.cb();
            await flush();
            expect(rc).toHaveBeenCalledTimes(1);
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(6)}, 1);
            timers.at(-1)!.cb(); // Fires mid-flight
            await flush();
            release(review(5));
            await flush();
            expect(timers).toHaveLength(3);
            expect(timers[2].cleared).toBe(false);
            timers[2].cb();
            await flush();
            expect(rc).toHaveBeenCalledTimes(2);
            expect(rc.mock.calls[1][0].versionId).toBe(6);
        });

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

        it('loadProblem rejecting still posts the initial state', async () => {
            const bg = createBackground({
                store: new TabStore(), getSettings: async () => DEFAULT_SETTINGS,
                reviewCode: vi.fn() as never,
                async loadProblem() {
                    throw new Error('x');
                },
            });
            const p = fakePort();
            bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 2});
            await flush();
            expect(p.sent).toHaveLength(1);
        });

        it('auto off in the settings cancels every tab\'s timer', async () => {
            const {bg, live} = setup({autoAnalyze: true});
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1);
            await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 2);
            expect(live()).toHaveLength(2);
            await bg.onSettingsChanged({...DEFAULT_SETTINGS, autoAnalyze: true}, {...DEFAULT_SETTINGS, autoAnalyze: false});
            expect(live()).toHaveLength(0);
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
            p.send({kind: 'analyze'});
            await flush();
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

        it('sends empty items for a hydrated review without reviewedCode', async () => {
            const store = new TabStore();
            const sendToTab = vi.fn(async () => {});
            const {reviewedCode: _dropped, ...legacy} = withIssues(1);
            const bg = createBackground({
                store,
                getSettings: async () => ({...DEFAULT_SETTINGS}),
                reviewCode: vi.fn(),
                sendToTab,
                loadTab: async () => ({
                    snapshot: snap(1), noEditor: false, review: legacy as unknown as Review, error: null,
                }),
            });
            await bg.onRelayMessage({kind: 'hello'}, 9);
            expect(sendToTab).toHaveBeenCalledWith(9, {
                kind: 'highlights', reviewedCode: '', reviewedAt: 0, items: [],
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

        it('sends no reveal without a review, or for a review without reviewedCode', async () => {
            const t = await analyzeTab(ok());
            t.sendToTab.mockClear();
            t.p.send({kind: 'reveal', start: 4, end: 6});
            await flush();
            expect(t.sendToTab).not.toHaveBeenCalled();
            const {reviewedCode: _dropped, ...legacy} = withIssues(1);
            t.store.hydrate(8, {
                snapshot: snap(1), noEditor: false, review: legacy as unknown as Review, error: null,
            });
            const p = fakePort();
            t.bg.onPanelConnect(p.port);
            p.send({kind: 'subscribe', tabId: 8});
            await flush();
            t.sendToTab.mockClear();
            p.send({kind: 'reveal', start: 2, end: 2});
            await flush();
            expect(t.sendToTab).not.toHaveBeenCalled();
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
