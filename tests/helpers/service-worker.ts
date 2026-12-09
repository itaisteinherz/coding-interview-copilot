import {vi} from 'vitest';
import {createBackground, type PadRecord} from '../../src/background/service-worker.js';
import {TabStore} from '../../src/background/store.js';
import {
    DEFAULT_SETTINGS as SHIPPED_DEFAULTS,
    originOf,
    type Settings,
} from '../../src/settings.js';
import type {Pack} from '../../src/shared/pack.js';
import type {
    Review,
    ReviewError,
    Snapshot,
    WorkerToTab,
} from '../../src/shared/types.js';
import {
    fakePort,
    flush,
    makeReview,
    makeSnapshot,
} from './fixtures.js';

// Manual-review defaults: auto-analyze tests opt in explicitly.
export const MANUAL_DEFAULTS: Settings = {...SHIPPED_DEFAULTS, autoAnalyze: false};

export const swSnap = (versionId: number, code = 'x = 1'): Snapshot =>
    makeSnapshot({code, versionId, capturedAt: 0});

export const swReview = (versionId: number, overrides: Partial<Review> = {}): Review =>
    makeReview({
        score: 4,
        summary: {
            overall: '', strengths: '', weaknesses: '', complexity: '',
        },
        issues: [],
        questions: [],
        reviewedCode: '',
        reviewedVersionId: versionId,
        reviewedAt: 0,
        servedBy: 'm',
        usage: undefined,
        ...overrides,
    });

export type ReviewCodeFn = (s: Snapshot, ctx?: unknown, options?: any) => Promise<Review | ReviewError>;

export type SwHarnessOptions = {
    settings?: Partial<Settings>;
    reviewCode?: ReviewCodeFn;
    packs?: Pack[];
    getPacks?: () => Promise<Pack[]>;
    pads?: Map<string, PadRecord>;
    tabs?: Map<number, unknown>;
    persistTabs?: boolean;
    persistPads?: boolean;
    now?: () => number;
    sendToTab?: (tabId: number, m: WorkerToTab) => Promise<void>;
    queryPadTabs?: () => Promise<number[]>;
    history?: Parameters<typeof createBackground>[0]['history'];
    fakeTimers?: boolean;
};

export function createSwHarness(options: SwHarnessOptions = {}) {
    const store = new TabStore();
    const timers: Array<{cb: () => void; ms: number; cleared: boolean}> = [];
    const cfg: Settings = {...MANUAL_DEFAULTS, ...options.settings};
    if (!options.settings?.apiKeys) {
        cfg.apiKeys = {[originOf(cfg.baseUrl)]: 'k'};
    }

    const rc = vi.fn(options.reviewCode ?? (async (s: Snapshot) => swReview(s.versionId)));
    const sendToTab = vi.fn(options.sendToTab ?? (async (_tabId: number, _m: WorkerToTab) => {}));
    const pads = options.pads ?? new Map<string, PadRecord>();
    const tabs = options.tabs ?? new Map<number, unknown>();
    const packs = options.packs ?? [];

    const shouldUseManualTimers = options.fakeTimers !== false;
    const bg = createBackground({
        store,
        getSettings: async () => cfg,
        reviewCode: rc as never,
        sendToTab,
        now: options.now,
        history: options.history,
        queryPadTabs: options.queryPadTabs,
        getPacks: options.getPacks ?? (options.packs ? async () => [...packs] : undefined),
        ...(options.persistPads && {
            loadPad: async url => pads.get(url),
            async savePad(url, rec) {
                pads.set(url, rec);
            },
        }),
        ...(options.persistTabs && {
            loadTab: async id => tabs.get(id) as never,
            async saveTab(id, rec) {
                // eslint-disable-next-line unicorn/prefer-structured-clone -- JSON round trip simulates session storage
                tabs.set(id, JSON.parse(JSON.stringify(rec)));
            },
            async removeTab(id) {
                tabs.delete(id);
            },
        }),
        ...(shouldUseManualTimers && {
            setTimeout(cb, ms) {
                timers.push({cb, ms, cleared: false});
                return timers.length - 1;
            },
            clearTimeout(h) {
                timers[h as number].cleared = true;
            },
        }),
    });

    const live = () => timers.filter(t => !t.cleared);

    const subscribe = async (tabId: number) => {
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId});
        await flush();
        return p;
    };

    const change = async (patch: Partial<Settings>) => {
        const before = {...cfg};
        Object.assign(cfg, patch);
        await bg.onSettingsChanged(before, {...cfg});
    };

    return {
        bg,
        store,
        rc,
        timers,
        live,
        cfg,
        sendToTab,
        pads,
        tabs,
        packs,
        subscribe,
        change,
    };
}
