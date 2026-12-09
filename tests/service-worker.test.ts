import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {createBackground, type PadRecord} from '../src/background/service-worker.js';
import {TabStore} from '../src/background/store.js';
import type {Review, Snapshot} from '../src/shared/types.js';
import {fakePort, flush} from './helpers/fixtures.js';
import {
    createSwHarness,
    MANUAL_DEFAULTS,
    swReview,
    swSnap,
} from './helpers/service-worker.js';

describe('service worker', () => {
    it('analyze calls reviewCode with snapshot, ctx and settings, and pushes state', async () => {
        const {bg, rc, subscribe} = createSwHarness({
            settings: {model: 'm1', baseUrl: 'https://api.together.ai/v1', scoreScale: {min: 0, max: 100}},
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(3)}, 7);
        const p = await subscribe(7);
        expect(p.sent.at(-1)!.state.status).toBe('ready');
        p.send({kind: 'set-problem', text: 'prob'});
        p.send({kind: 'analyze'});
        await flush();
        expect(rc).toHaveBeenCalledWith(swSnap(3), {problem: 'prob', previousQuestions: [], pack: null}, {
            apiKey: 'k', model: 'm1', baseUrl: 'https://api.together.ai/v1', reasoningEffort: 'low', scale: {min: 0, max: 100}, cacheKey: 'cic-tab-7', signal: expect.any(AbortSignal), onPhase: expect.any(Function),
        });
        const states = p.sent.map(m => m.state.status);
        expect(states).toContain('analyzing');
        expect(p.sent.at(-1)!.state.review?.reviewedVersionId).toBe(3);
    });

    it('passes only the key for the active provider\'s origin', async () => {
        const apiKeys = {'https://api.openai.com': 'sk-openai', 'https://api.together.ai': 'tg-key'};
        const {bg, rc, subscribe} = createSwHarness({settings: {apiKeys, baseUrl: 'https://api.together.ai/v1'}});
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1);
        const p = await subscribe(1);
        p.send({kind: 'analyze'});
        await flush();
        expect((rc.mock.calls[0] as any)[2].apiKey).toBe('tg-key');
    });

    it('passes through a no-key error without extra handling', async () => {
        const {bg, subscribe} = createSwHarness({
            settings: {apiKeys: {}},
            reviewCode: async () => ({kind: 'no-key' as const, message: 'no key'}),
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1);
        const p = await subscribe(1);
        p.send({kind: 'analyze'});
        await flush();
        expect(p.sent.at(-1)!.state.status).toBe('error');
        expect(p.sent.at(-1)!.state.error?.kind).toBe('no-key');
    });

    it('stops pushing to a disconnected port', async () => {
        const {bg, subscribe} = createSwHarness();
        const p = await subscribe(1);
        p.disconnect();
        const n = p.sent.length;
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1);
        expect(p.sent.length).toBe(n);
    });

    it('restores problem from session storage on subscribe', async () => {
        const pads = new Map<string, PadRecord>([['https://rustpad.io/#x', {problem: 'saved'}]]);
        const {bg, subscribe} = createSwHarness({persistPads: true, pads});
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 2, 'https://rustpad.io/#x');
        const p = await subscribe(2);
        expect(p.sent.at(-1)!.state.problem).toBe('saved');
    });

    it('pushes state for each reported phase', async () => {
        const {bg, subscribe} = createSwHarness({
            async reviewCode(s, _c, o) {
                o.onPhase?.('sending');
                o.onPhase?.('thinking');
                return swReview(s.versionId);
            },
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1);
        const p = await subscribe(1);
        p.send({kind: 'analyze'});
        await flush();
        const phases = p.sent.map(m => m.state.progress?.phase);
        expect(phases).toContain('thinking');
        expect(p.sent.find(m => m.state.progress?.phase === 'thinking')!.state.progress!.reached).toEqual(['sending', 'thinking']);
    });
});

describe('problem per pad', () => {
    const PAD = 'https://rustpad.io/#abc';

    function padSetup() {
        const h = createSwHarness({persistPads: true});
        const problemOf = async (tabId: number) => {
            const p = await h.subscribe(tabId);
            return p.sent.at(-1)!.state.problem;
        };

        const setProblem = async (tabId: number, text: string) => {
            const p = await h.subscribe(tabId);
            p.send({kind: 'set-problem', text});
            await flush();
        };

        return {...h, problemOf, setProblem};
    }

    it('keeps the problem per pad: a new tab on the same pad URL gets it', async () => {
        const {bg, setProblem, problemOf} = padSetup();
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, PAD);
        await setProblem(1, 'Two sum');
        bg.onTabRemoved(1);
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 2, PAD);
        expect(await problemOf(2)).toBe('Two sum');
    });

    it('pads that differ only by hash keep separate problems', async () => {
        const {bg, setProblem, problemOf} = padSetup();
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, 'https://rustpad.io/#abc');
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 2, 'https://rustpad.io/#def');
        await setProblem(1, 'A');
        await setProblem(2, 'B');
        expect(await problemOf(1)).toBe('A');
        expect(await problemOf(2)).toBe('B');
    });

    it('a tab that navigates to another pad shows that pad\'s problem', async () => {
        const {bg, setProblem, problemOf} = padSetup();
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, 'https://rustpad.io/#abc');
        await setProblem(1, 'A');
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(2)}, 1, 'https://rustpad.io/#def');
        expect(await problemOf(1)).toBe('');
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(3)}, 1, 'https://rustpad.io/#abc');
        expect(await problemOf(1)).toBe('A');
    });

    it('text typed before the pad URL is known is kept and saved when it arrives', async () => {
        const {bg, pads, setProblem, problemOf} = padSetup();
        await setProblem(1, 'Typed early');
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, PAD);
        await flush();
        expect(await problemOf(1)).toBe('Typed early');
        expect(pads.get(PAD)).toEqual({problem: 'Typed early'});
    });

    it('text typed before the pad URL is known wins over an existing record without overwriting it', async () => {
        const {bg, pads, setProblem, problemOf} = padSetup();
        pads.set(PAD, {problem: 'Stored'});
        await setProblem(1, 'Typed early');
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, PAD);
        await flush();
        expect(await problemOf(1)).toBe('Typed early');
        expect(pads.get(PAD)).toEqual({problem: 'Stored'});
    });

    it('the interview clock starts with the first review and resets when the tab moves to another pad', async () => {
        let clockMs = 5000;
        const {bg, subscribe} = createSwHarness({persistPads: true, now: () => clockMs});
        const startedAt = (p: ReturnType<typeof fakePort>) => p.sent.at(-1)!.state.clockStartedAt;

        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, 'https://rustpad.io/#abc');
        const p = await subscribe(1);
        expect(startedAt(p)).toBeNull();
        p.send({kind: 'analyze'});
        await flush();
        expect(startedAt(p)).toBe(5000);
        clockMs = 9000;
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(2)}, 1, 'https://rustpad.io/#abc');
        expect(startedAt(await subscribe(1))).toBe(5000); // Same pad: kept
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(3)}, 1, 'https://rustpad.io/#def');
        expect(startedAt(await subscribe(1))).toBeNull();
    });

    it('moving the tab to another pad starts over: the old pad\'s review and timeline do not carry over', async () => {
        const {bg, subscribe} = createSwHarness({persistPads: true});
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, 'https://rustpad.io/#abc');
        const p = await subscribe(1);
        p.send({kind: 'analyze'});
        await flush();
        expect(p.sent.at(-1)!.state).toMatchObject({status: 'ready', timeline: [{seq: 1}]});
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(2)}, 1, 'https://rustpad.io/#def');
        expect(p.sent.at(-1)!.state).toMatchObject({review: null, timeline: [], clockStartedAt: null});
    });

    it('removing a tab keeps its pad\'s problem', async () => {
        const {bg, pads, setProblem} = padSetup();
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1, PAD);
        await setProblem(1, 'Two sum');
        bg.onTabRemoved(1);
        await flush();
        expect(pads.get(PAD)).toEqual({problem: 'Two sum'});
    });
});

describe('service worker resilience', () => {
    it('getSettings rejecting yields an error state, not stuck analyzing', async () => {
        const store = new TabStore();
        const bg = createBackground({
            store,
            async getSettings() {
                throw new Error('storage');
            },
            reviewCode: vi.fn() as never,
        });
        store.onSnapshot(1, swSnap(1));
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 1});
        p.send({kind: 'analyze'});
        await flush();
        expect(p.sent.at(-1)!.state.status).toBe('error');
    });

    it('loadPad rejecting still posts the initial state', async () => {
        const bg = createBackground({
            store: new TabStore(),
            getSettings: async () => MANUAL_DEFAULTS,
            reviewCode: vi.fn() as never,
            async loadPad() {
                throw new Error('x');
            },
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 2, 'https://rustpad.io/#x');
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
            store: new TabStore(),
            getSettings: async () => MANUAL_DEFAULTS,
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
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 2, 'https://rustpad.io/#a');
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(2)}, 2, 'https://rustpad.io/#b');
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
        const {
            bg, store, live, rc, subscribe,
        } = createSwHarness({
            settings: {autoAnalyze: true},
            // eslint-disable-next-line unicorn/prefer-promise-with-resolvers -- tsconfig lib is ES2022
            reviewCode: (_s: Snapshot) => new Promise<Review>(resolve => {
                release = resolve;
            }),
        });
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 1);
        const p = await subscribe(1); // Auto-analyze started the review
        bg.onTabRemoved(1);
        const n = p.sent.length;
        release(swReview(1));
        await flush();
        expect(p.sent.length).toBe(n);
        expect(store.has(1)).toBe(false);
        // Timer scheduled while settings were loading must not survive removal
        const pending = bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(2)}, 3);
        bg.onTabRemoved(3);
        await pending;
        expect(live()).toHaveLength(0);
        expect(store.has(3)).toBe(false);
        expect(rc).toHaveBeenCalledTimes(1);
    });
});
