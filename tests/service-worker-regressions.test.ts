import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {
    createBackground,
    senderPadUrl,
    toggleTabSidePanel,
    type PortLike,
    type SidePanelApi,
} from '../src/background/service-worker.js';
import {TabStore} from '../src/background/store.js';
import {DEFAULT_SETTINGS as SHIPPED_DEFAULTS, originOf} from '../src/settings.js';
import type {Pack} from '../src/shared/pack.js';
import type {
    PanelToWorker,
    Review,
    Snapshot,
    WorkerToPanel,
    WorkerToTab,
} from '../src/shared/types.js';

const DEFAULT_SETTINGS = {...SHIPPED_DEFAULTS, autoAnalyze: false};
const snap = (v: number, code = `code ${v}`): Snapshot => ({
    code, language: 'python', versionId: v, capturedAt: v * 1000,
});
const review = (v: number, code = `code ${v}`): Review => ({
    score: 4,
    scale: {min: 1, max: 5},
    summary: {
        overall: 'Solid solution.', strengths: 'Clear.', weaknesses: 'None.', complexity: 'O(n).',
    },
    issues: [{
        line: 1, endLine: null, severity: 'error', category: 'bug', message: 'bug',
    }],
    questions: [],
    reviewedCode: code,
    reviewedVersionId: v,
    reviewedAt: v * 1000,
    servedBy: 'm',
});
const pack = (id: string, title: string, problem: string): Pack => ({
    id, title, problem, reference: '', pitfalls: [], hints: [], scoring: '', questions: [],
});
const flush = async () => {
    for (let i = 0; i < 10; i++) {
        // eslint-disable-next-line no-await-in-loop -- drain microtasks
        await Promise.resolve();
    }
};

function fakePort(options: {throwAfterDisconnect?: boolean} = {}) {
    const sent: WorkerToPanel[] = [];
    let onMessage: (m: PanelToWorker) => void = () => {};
    let onDisconnect: () => void = () => {};
    let isDisconnected = false;
    const port: PortLike = {
        postMessage(m) {
            if (isDisconnected && options.throwAfterDisconnect) {
                throw new Error('Attempting to use a disconnected port object');
            }

            sent.push(m);
        },
        onMessage: {
            addListener(cb) {
                onMessage = cb;
            },
        },
        onDisconnect: {
            addListener(cb) {
                onDisconnect = cb;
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
            isDisconnected = true;
            onDisconnect();
        },
    };
}

describe('service worker regression fixes', () => {
    it('disconnecting during async subscribe does not leak a dead port or wedge analyze', async () => {
        let releaseLoad!: () => void;
        const loadTab = vi.fn<() => Promise<undefined>>()
            .mockImplementationOnce(async () => new Promise<undefined>(resolve => {
                releaseLoad = () => {
                    resolve(undefined);
                };
            }))
            .mockResolvedValue(undefined);
        const rc = vi.fn(async (s: Snapshot) => review(s.versionId, s.code));
        const store = new TabStore();
        const bg = createBackground({
            store,
            getSettings: async () => ({...DEFAULT_SETTINGS, apiKeys: {[originOf(DEFAULT_SETTINGS.baseUrl)]: 'k'}}),
            reviewCode: rc,
            loadTab,
        });
        const dead = fakePort({throwAfterDisconnect: true});
        bg.onPanelConnect(dead.port);
        dead.send({kind: 'subscribe', tabId: 5});
        dead.disconnect();
        releaseLoad();
        await flush();

        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 5, 'https://rustpad.io/#a');
        const live = fakePort({throwAfterDisconnect: true});
        bg.onPanelConnect(live.port);
        live.send({kind: 'subscribe', tabId: 5});
        await flush();
        live.send({kind: 'analyze'});
        await flush();
        expect(rc).toHaveBeenCalledTimes(1);
        expect(live.sent.at(-1)!.state.status).toBe('ready');
        expect(live.sent.at(-1)!.state.review?.reviewedVersionId).toBe(1);
    });

    it('clears editor highlights when picking a new pack or moving to another pad', async () => {
        const sendToTab = vi.fn(async (_tabId: number, _m: WorkerToTab) => {});
        const p1 = pack('p1', 'One', 'Problem 1');
        const p2 = pack('p2', 'Two', 'Problem 2');
        const bg = createBackground({
            store: new TabStore(),
            getSettings: async () => ({...DEFAULT_SETTINGS, apiKeys: {[originOf(DEFAULT_SETTINGS.baseUrl)]: 'k'}}),
            reviewCode: vi.fn(async (s: Snapshot) => review(s.versionId, s.code)),
            sendToTab,
            getPacks: async () => [p1, p2],
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, 'https://rustpad.io/#a');
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 1});
        await flush();
        p.send({kind: 'analyze'});
        await flush();
        sendToTab.mockClear();

        p.send({kind: 'set-pack', packId: 'p2'});
        await flush();
        expect(sendToTab).toHaveBeenCalledWith(1, {
            kind: 'highlights', reviewedCode: '', reviewedAt: 0, items: [],
        });

        p.send({kind: 'analyze'});
        await flush();
        sendToTab.mockClear();
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(2)}, 1, 'https://rustpad.io/#b');
        expect(sendToTab).toHaveBeenCalledWith(1, {
            kind: 'highlights', reviewedCode: '', reviewedAt: 0, items: [],
        });
    });

    it('aborts an in-flight review when the tab is removed or switches question', async () => {
        const signals: AbortSignal[] = [];
        const rc = vi.fn(async (_s: Snapshot, _c: unknown, o: {signal?: AbortSignal}) => {
            if (o.signal) {
                signals.push(o.signal);
            }

            return new Promise<Review>(() => {});
        });
        const bg = createBackground({
            store: new TabStore(),
            getSettings: async () => ({...DEFAULT_SETTINGS, apiKeys: {[originOf(DEFAULT_SETTINGS.baseUrl)]: 'k'}}),
            reviewCode: rc,
            getPacks: async () => [pack('p1', 'One', 'P1')],
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, 'https://rustpad.io/#a');
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 1});
        await flush();
        p.send({kind: 'analyze'});
        await flush();
        expect(signals[0]?.aborted).toBe(false);

        p.send({kind: 'set-pack', packId: 'p1'});
        await flush();
        expect(signals[0]?.aborted).toBe(true);

        p.send({kind: 'analyze'});
        await flush();
        expect(signals[1]?.aborted).toBe(false);
        bg.onTabRemoved(1);
        expect(signals[1]?.aborted).toBe(true);
    });

    it('starts a new history session on the first non-empty snapshot when a new pack was picked on an empty pad', async () => {
        const history = {
            snapshot: vi.fn(async () => {}),
            startSession: vi.fn(async () => {}),
            review: vi.fn(async () => {}),
            forgetTab: vi.fn(),
        };
        const bg = createBackground({
            store: new TabStore(),
            getSettings: async () => ({...DEFAULT_SETTINGS, apiKeys: {[originOf(DEFAULT_SETTINGS.baseUrl)]: 'k'}}),
            reviewCode: vi.fn(async (s: Snapshot) => review(s.versionId, s.code)),
            getPacks: async () => [pack('p2', 'Two', 'Problem 2')],
            history,
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1, 'q1()')}, 1, 'https://rustpad.io/#a');
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 1});
        await flush();
        p.send({kind: 'analyze'});
        await flush();
        // Candidate clears the pad before the interviewer picks question 2.
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(2, ' '.repeat(3))}, 1, 'https://rustpad.io/#a');
        history.startSession.mockClear();
        history.snapshot.mockClear();

        p.send({kind: 'set-pack', packId: 'p2'});
        await flush();
        expect(history.startSession).not.toHaveBeenCalled();

        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(3, 'q2()')}, 1, 'https://rustpad.io/#a');
        expect(history.startSession).toHaveBeenCalledWith(1, snap(3, 'q2()'), {padUrl: 'https://rustpad.io/#a', problem: 'Problem 2'});
        expect(history.snapshot).not.toHaveBeenCalled();
    });

    it('onTabLeftPad drops pad state and pushes no-pad to open panels', async () => {
        const removeTab = vi.fn(async () => {});
        const store = new TabStore();
        const bg = createBackground({
            store,
            getSettings: async () => ({...DEFAULT_SETTINGS, apiKeys: {[originOf(DEFAULT_SETTINGS.baseUrl)]: 'k'}}),
            reviewCode: vi.fn(async (s: Snapshot) => review(s.versionId, s.code)),
            removeTab,
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 3, 'https://rustpad.io/#a');
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 3});
        await flush();
        p.send({kind: 'analyze'});
        await flush();
        expect(p.sent.at(-1)!.state.review).not.toBeNull();

        expect(bg.hasTab(3)).toBe(true);
        bg.onTabLeftPad(3);
        expect(bg.hasTab(3)).toBe(false);
        expect(store.has(3)).toBe(false);
        expect(removeTab).toHaveBeenCalledWith(3);
        expect(p.sent.at(-1)!.state.status).toBe('no-pad');
        expect(p.sent.at(-1)!.state.review).toBeNull();
    });

    it('moving to another pad does not delay its first auto-review with the old pad settle timer', async () => {
        let clock = 20_000;
        const rc = vi.fn(async (s: Snapshot) => review(s.versionId, s.code));
        const bg = createBackground({
            store: new TabStore(),
            getSettings: async () => ({...DEFAULT_SETTINGS, autoAnalyze: true, apiKeys: {[originOf(DEFAULT_SETTINGS.baseUrl)]: 'k'}}),
            reviewCode: rc,
            now: () => clock,
            setTimeout: vi.fn(() => 1),
            clearTimeout: vi.fn<() => void>(),
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1, 'pad a')}, 1, 'https://rustpad.io/#a');
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 1});
        await flush();
        expect(rc).toHaveBeenCalledTimes(1);

        clock += 15_000; // Past AUTO_SPACING_MS
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(2, 'pad b')}, 1, 'https://rustpad.io/#b');
        await flush();
        expect(rc).toHaveBeenCalledTimes(2);
    });

    it('an aborted review finishing does not evict a newer review\'s AbortController', async () => {
        const signals: AbortSignal[] = [];
        let rejectFirst!: (error: Error) => void;
        const rc = vi.fn()
            .mockImplementationOnce(async (_s: Snapshot, _c: unknown, o: {signal?: AbortSignal}) => {
                signals.push(o.signal!);
                // eslint-disable-next-line unicorn/prefer-promise-with-resolvers -- tsconfig lib is ES2022
                return new Promise<Review>((_resolve, reject) => {
                    rejectFirst = reject;
                });
            })
            .mockImplementationOnce(async (_s: Snapshot, _c: unknown, o: {signal?: AbortSignal}) => {
                signals.push(o.signal!);
                return new Promise<Review>(() => {});
            });
        let clock = 20_000;
        const bg = createBackground({
            store: new TabStore(),
            getSettings: async () => ({...DEFAULT_SETTINGS, autoAnalyze: true, apiKeys: {[originOf(DEFAULT_SETTINGS.baseUrl)]: 'k'}}),
            reviewCode: rc,
            getPacks: async () => [pack('p1', 'One', 'P1')],
            now: () => clock,
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 1, 'https://rustpad.io/#a');
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 1});
        await flush();
        expect(signals).toHaveLength(1);

        clock += 15_000;
        p.send({kind: 'set-pack', packId: 'p1'});
        await flush();
        expect(signals[0].aborted).toBe(true);
        expect(signals).toHaveLength(2);
        expect(signals[1].aborted).toBe(false);

        rejectFirst(new Error('aborted'));
        await flush();
        bg.onTabRemoved(1);
        expect(signals[1].aborted).toBe(true);
    });

    it('switching pads cancels a pending auto-analyze timer before loadPadProblem finishes', async () => {
        let timerCb: (() => void) | undefined;
        let releasePadB!: (record: {problem: string}) => void;
        const rc = vi.fn(async (s: Snapshot) => review(s.versionId, s.code));
        let clock = 1000;
        const bg = createBackground({
            store: new TabStore(),
            getSettings: async () => ({...DEFAULT_SETTINGS, autoAnalyze: true, apiKeys: {[originOf(DEFAULT_SETTINGS.baseUrl)]: 'k'}}),
            reviewCode: rc,
            now: () => clock,
            setTimeout(cb) {
                timerCb = cb;
                return 1;
            },
            clearTimeout() {
                timerCb = undefined;
            },
            async loadPad(url) {
                if (url.endsWith('#a')) {
                    return {problem: 'Pad A problem'};
                }

                // eslint-disable-next-line unicorn/prefer-promise-with-resolvers -- tsconfig lib is ES2022
                return new Promise(resolve => {
                    releasePadB = resolve;
                });
            },
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1, 'a1')}, 1, 'https://rustpad.io/#a');
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 1});
        await flush();
        expect(rc).toHaveBeenCalledTimes(1);

        clock += 1000;
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(2, 'a2')}, 1, 'https://rustpad.io/#a');
        expect(timerCb).toBeDefined();

        clock += 15_000;
        const moving = bg.onRelayMessage({kind: 'snapshot', snapshot: snap(3, 'b1')}, 1, 'https://rustpad.io/#b');
        await flush();
        expect(timerCb).toBeUndefined();
        releasePadB({problem: 'Pad B problem'});
        await moving;
        await flush();
        expect(rc).toHaveBeenCalledTimes(2);
        expect((rc.mock.calls[1] as unknown[])[1]).toMatchObject({problem: 'Pad B problem'});
    });

    it('disconnecting during subscribe does not silently arm the tab', async () => {
        let releasePacks!: (list: Pack[]) => void;
        const store = new TabStore();
        const bg = createBackground({
            store,
            getSettings: async () => DEFAULT_SETTINGS,
            reviewCode: vi.fn(),
            // eslint-disable-next-line unicorn/prefer-promise-with-resolvers -- tsconfig lib is ES2022
            getPacks: async () => new Promise(resolve => {
                releasePacks = resolve;
            }),
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap(1)}, 9, 'https://rustpad.io/#a');
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 9});
        await flush();
        p.disconnect();
        releasePacks([]);
        await flush();
        expect(store.isArmed(9)).toBe(false);
    });

    it('senderPadUrl prefers sender.tab.url (with dynamic #padId) over sender.url', () => {
        expect(senderPadUrl({url: 'https://rustpad.io/', tab: {url: 'https://rustpad.io/#yfikUl'}}))
            .toBe('https://rustpad.io/#yfikUl');
        expect(senderPadUrl({url: 'https://rustpad.io/#a'}))
            .toBe('https://rustpad.io/#a');
        expect(senderPadUrl({tab: {}})).toBeUndefined();
    });

    it('a new rustpad tab does not inherit the previous pad\'s chosen pack when keyed by full tab URL', async () => {
        const pads = new Map<string, {problem: string; packId?: string}>();
        const p1 = pack('p1', 'Two Sum', 'Find two indices');
        const bg = createBackground({
            store: new TabStore(),
            getSettings: async () => DEFAULT_SETTINGS,
            reviewCode: vi.fn(),
            getPacks: async () => [p1],
            loadPad: async url => pads.get(url),
            async savePad(url, rec) {
                pads.set(url, rec);
            },
        });

        // Tab 1 opens https://rustpad.io/ which assigns #padA; user opens copilot and picks pack p1.
        await bg.onRelayMessage(
            {kind: 'snapshot', snapshot: snap(1, '')},
            1,
            senderPadUrl({url: 'https://rustpad.io/', tab: {url: 'https://rustpad.io/#padA'}}),
        );
        const port1 = fakePort();
        bg.onPanelConnect(port1.port);
        port1.send({kind: 'subscribe', tabId: 1});
        await flush();
        expect(bg.hasPanel(1)).toBe(true);
        port1.send({kind: 'set-pack', packId: 'p1'});
        await flush();
        expect(port1.sent.at(-1)!.state.pack?.id).toBe('p1');
        expect(port1.sent.at(-1)!.state.problem).toBe('Find two indices');

        // Tab 2 opens a fresh https://rustpad.io/ which assigns #padB; it must start with no pack or problem.
        await bg.onRelayMessage(
            {kind: 'snapshot', snapshot: snap(1, '')},
            2,
            senderPadUrl({url: 'https://rustpad.io/', tab: {url: 'https://rustpad.io/#padB'}}),
        );
        const port2 = fakePort();
        bg.onPanelConnect(port2.port);
        port2.send({kind: 'subscribe', tabId: 2});
        await flush();
        expect(port2.sent.at(-1)!.state.padUrl).toBe('https://rustpad.io/#padB');
        expect(port2.sent.at(-1)!.state.pack).toBeNull();
        expect(port2.sent.at(-1)!.state.problem).toBe('');
    });

    it('toggleTabSidePanel opens a tab-specific panel synchronously when closed and disables it when open', () => {
        const calls: string[] = [];
        const sidePanel: SidePanelApi = {
            setOptions: vi.fn(async options => {
                calls.push(`setOptions:${JSON.stringify(options)}`);
            }),
            open: vi.fn(async options => {
                calls.push(`open:${JSON.stringify(options)}`);
            }),
        };

        toggleTabSidePanel(42, false, sidePanel);
        expect(calls).toEqual([
            'setOptions:{"tabId":42,"path":"sidepanel.html?tab=42&panel=1","enabled":true}',
            'open:{"tabId":42}',
        ]);

        calls.length = 0;
        toggleTabSidePanel(42, true, sidePanel);
        expect(calls).toEqual([
            'setOptions:{"tabId":42,"enabled":false}',
        ]);
    });
});
