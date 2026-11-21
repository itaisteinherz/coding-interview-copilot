import {describe, expect, it} from 'vitest';
import {createHistoryRecorder} from '../src/background/history.js';
import {createBackground, type PortLike} from '../src/background/service-worker.js';
import {TabStore} from '../src/background/store.js';
import {createLock, loadIndex, loadSession} from '../src/history/storage.js';
import {DEFAULT_SETTINGS as SHIPPED_DEFAULTS, originOf} from '../src/settings.js';
import type {PanelToWorker, Snapshot} from '../src/shared/types.js';
import {fakeStorage, review, snap} from './history-fakes.js';

// These tests drive reviews by hand (auto-analyze tests turn it on explicitly).
const DEFAULT_SETTINGS = {...SHIPPED_DEFAULTS, autoAnalyze: false};

const flush = async () => {
    for (let i = 0; i < 30; i++) {
        // eslint-disable-next-line no-await-in-loop -- let the recorder's chained storage calls settle
        await new Promise(r => {
            setTimeout(r, 0);
        });
    }
};

describe('service worker history hooks', () => {
    it('records relayed snapshots under the sender pad URL and links finished reviews', async () => {
        const fake = fakeStorage();
        let t = 1_000_000;
        const history = createHistoryRecorder({
            storage: fake.storage, isEnabled: async () => true, now: () => t, newId: () => 's1', lock: createLock(undefined),
        });
        const bg = createBackground({
            store: new TabStore(),
            getSettings: async () => ({...DEFAULT_SETTINGS, apiKeys: {[originOf(DEFAULT_SETTINGS.baseUrl)]: 'k'}}),
            reviewCode: async (s: Snapshot) => review(s.code, s.versionId, t),
            history,
        });
        let onMessage: (m: PanelToWorker) => void = () => {};
        const port: PortLike = {
            postMessage() {},
            onMessage: {
                addListener(cb) {
                    onMessage = cb;
                },
            },
            onDisconnect: {addListener() {}},
        };
        bg.onPanelConnect(port);
        onMessage({kind: 'subscribe', tabId: 7}); // Only a tab the copilot was opened on is recorded
        await flush();
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap('a = 1', 1, t)}, 7, 'https://rustpad.io/#pad');
        await flush();
        t += 10_000;
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap('a = 2', 2, t)}, 7);
        await flush();
        t += 1000;
        onMessage({kind: 'analyze'});
        await flush();

        const index = await loadIndex(fake.storage);
        expect(Object.values(index).map(m => m.padUrl)).toEqual(['https://rustpad.io/#pad']);
        const s = (await loadSession(fake.storage, 's1'))!;
        expect(s.snapshots.map(x => x.code)).toEqual(['a = 1', 'a = 2']);
        expect(s.reviews).toHaveLength(1);
        expect(s.snapshots.find(x => x.seq === s.reviews[0].snapshotSeq)?.code).toBe('a = 2');
    });

    function setup() {
        const fake = fakeStorage();
        const history = createHistoryRecorder({
            storage: fake.storage, isEnabled: async () => true, now: () => 1_000_000, newId: () => 's1', lock: createLock(undefined),
        });
        const bg = createBackground({
            store: new TabStore(),
            getSettings: async () => DEFAULT_SETTINGS,
            reviewCode: async (s: Snapshot) => review(s.code, s.versionId, 1_000_000),
            history,
        });
        const open = async (tabId: number) => {
            let onMessage: (m: PanelToWorker) => void = () => {};
            let onDisconnect: () => void = () => {};
            bg.onPanelConnect({
                postMessage() {},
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
            });
            onMessage({kind: 'subscribe', tabId});
            await flush();
            return onDisconnect;
        };

        return {fake, bg, open};
    }

    it('records nothing for a tab no panel was opened on', async () => {
        const {fake, bg} = setup();
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap('a = 1', 1, 1)}, 7, 'https://rustpad.io/#pad');
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap('a = 2', 2, 2)}, 7);
        await flush();
        expect(await loadIndex(fake.storage)).toEqual({});
    });

    it('opening a panel records the tab\'s current snapshot, and later ones keep recording after it closes', async () => {
        const {fake, bg, open} = setup();
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap('a = 1', 1, 10_000)}, 7, 'https://rustpad.io/#pad');
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap('a = 2', 2, 20_000)}, 7);
        await flush();
        expect(await loadIndex(fake.storage)).toEqual({});
        const disconnect = await open(7);
        expect((await loadSession(fake.storage, 's1'))!.snapshots.map(x => x.code)).toEqual(['a = 2']);
        disconnect();
        await bg.onRelayMessage({kind: 'snapshot', snapshot: snap('a = 3', 3, 40_000)}, 7);
        await flush();
        expect((await loadSession(fake.storage, 's1'))!.snapshots.map(x => x.code)).toEqual(['a = 2', 'a = 3']);
    });
});
