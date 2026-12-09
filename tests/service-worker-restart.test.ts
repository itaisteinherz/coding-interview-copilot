import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {createBackground} from '../src/background/service-worker.js';
import {TabStore} from '../src/background/store.js';
import {fakePort, flush} from './helpers/fixtures.js';
import {
    createSwHarness,
    MANUAL_DEFAULTS,
    swReview,
    swSnap,
    type ReviewCodeFn,
} from './helpers/service-worker.js';

describe('worker restart (state persisted in session storage)', () => {
    const boot = (tabs: Map<number, unknown>, reviewCode?: ReviewCodeFn, extra: Parameters<typeof createSwHarness>[0] = {}) =>
        createSwHarness({
            tabs,
            persistTabs: true,
            reviewCode,
            ...extra,
        });

    it('the armed flag survives a restart; a record without it is not armed', async () => {
        const tabs = new Map<number, unknown>();
        const first = boot(tabs);
        await first.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 5);
        await first.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 6);
        await first.subscribe(5);
        const record = (id: number) => tabs.get(id) as {isArmed?: boolean};
        expect(record(5).isArmed).toBe(true);
        delete record(6).isArmed; // As written by an older version
        const history = {
            snapshot: vi.fn(async (_tabId: number) => {}),
            startSession: vi.fn(async () => {}),
            review: vi.fn(async () => {}),
            forgetTab: vi.fn(),
        };
        const second = boot(tabs, undefined, {settings: {autoAnalyze: true}, history, fakeTimers: false});
        await second.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(2)}, 6);
        await second.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(2)}, 5);
        await flush();
        // Only the armed tab is still recorded; neither is reviewed until a panel shows it again.
        expect(history.snapshot.mock.calls.map(c => c[0])).toEqual([5]);
        expect(second.rc).not.toHaveBeenCalled();
        await second.subscribe(5);
        expect(second.rc).toHaveBeenCalledTimes(1);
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
            getSettings: async () => ({...MANUAL_DEFAULTS}),
            reviewCode: vi.fn() as never,
            async loadTab() {
                await gate;
                return {
                    snapshot: swSnap(1), noEditor: false, review: null, error: null,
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
        const tabs = new Map<number, unknown>();
        const first = boot(tabs);
        await first.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 5);
        const p1 = await first.subscribe(5);
        p1.send({kind: 'analyze'});
        await flush();
        expect(p1.sent.at(-1)!.state.review?.reviewedVersionId).toBe(1);

        const second = boot(tabs);
        const p2 = await second.subscribe(5);
        const st = p2.sent.at(-1)!.state;
        expect(st.status).toBe('ready');
        expect(st.review?.reviewedVersionId).toBe(1);
        expect(st.snapshot?.versionId).toBe(1);
        p2.send({kind: 'analyze'});
        await flush();
        expect(second.rc).toHaveBeenCalledTimes(1);
        expect(p2.sent.at(-1)!.state.status).toBe('ready');
    });

    it('ticks, the timeline and the pad URL survive a restart; a tick is pushed to the panel and persisted', async () => {
        const tabs = new Map<number, unknown>();
        const first = boot(tabs, async s => ({...swReview(s.versionId), questions: [{question: 'Why?', why: '', lines: []}]}));
        await first.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 5, 'https://rustpad.io/#pad');
        const p1 = await first.subscribe(5);
        p1.send({kind: 'analyze'});
        await flush();
        p1.send({kind: 'ask', question: 'Why?', asked: true});
        await flush();
        expect(p1.sent.at(-1)!.state.asked).toEqual(['Why?']);
        const port = await boot(tabs).subscribe(5);
        const st = port.sent.at(-1)!.state;
        expect(st.asked).toEqual(['Why?']);
        expect(st.timeline.map(entry => entry.seq)).toEqual([1]);
        expect(st.padUrl).toBe('https://rustpad.io/#pad');
    });

    it('tab removal deletes the persisted record', async () => {
        const tabs = new Map<number, unknown>();
        const h = boot(tabs);
        await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 5);
        expect(tabs.has(5)).toBe(true);
        h.bg.onTabRemoved(5);
        await flush();
        expect(tabs.has(5)).toBe(false);
    });
});
