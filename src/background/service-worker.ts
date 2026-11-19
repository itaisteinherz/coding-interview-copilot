import {
    DEFAULT_SETTINGS,
    activeApiKey,
    getSettings,
    type Settings,
} from '../settings.js';
import {reviewCode} from '../review/client.js';
import type {
    PanelToWorker,
    RelayMessage,
    WorkerToPanel,
    WorkerToTab,
} from '../shared/types.js';
import {noop} from '../shared/noop.js';
import {issueItems} from '../shared/highlights.js';
import {TabStore, type PersistedTab} from './store.js';
import {injectIntoOpenTabs, openPadTabIds, syncContentScripts} from './origins.js';

export type PortLike = {
    postMessage(m: WorkerToPanel): void;
    onMessage: {addListener(cb: (m: PanelToWorker) => void): void};
    onDisconnect: {addListener(cb: () => void): void};
};

export type Deps = {
    store: TabStore;
    getSettings: () => Promise<Settings>;
    reviewCode: typeof reviewCode;
    sendToTab?: (tabId: number, m: WorkerToTab) => Promise<void>;
    // Open Rustpad tabs (rustpad.io + granted custom origins), including ones this worker has not seen since it started.
    queryPadTabs?: () => Promise<number[]>;
    now?: () => number;
    setTimeout?: (cb: () => void, ms: number) => unknown;
    clearTimeout?: (h: unknown) => void;
    loadProblem?: (tabId: number) => Promise<string | undefined>;
    saveProblem?: (tabId: number, text: string) => Promise<void>;
    removeProblem?: (tabId: number) => Promise<void>;
    // MV3 kills the worker after ~30 s idle: per-tab state is mirrored to storage and restored lazily.
    loadTab?: (tabId: number) => Promise<PersistedTab | undefined>;
    saveTab?: (tabId: number, rec: PersistedTab) => Promise<void>;
    removeTab?: (tabId: number) => Promise<void>;
};

export function createBackground(deps: Deps) {
    const {store} = deps;
    const setT = deps.setTimeout ?? ((cb, ms) => setTimeout(cb, ms));
    const clearT = deps.clearTimeout ?? (h => {
        clearTimeout(h as ReturnType<typeof setTimeout>);
    });
    const now = deps.now ?? Date.now;
    const ports = new Map<number, Set<PortLike>>();
    const timers = new Map<number, unknown>();

    const removals = new Map<number, number>(); // Bumped on tab removal so in-flight loads don't resurrect the tab
    const loading = new Map<number, Promise<void>>();
    /**
  Restores this tab's persisted record once per worker lifetime, before any message mutates the tab.
  */
    function ensureLoaded(tabId: number): Promise<void> {
        if (store.has(tabId) || !deps.loadTab) {
            return Promise.resolve();
        }

        let p = loading.get(tabId);
        if (!p) {
            const gen = removals.get(tabId) ?? 0;
            p = deps
                .loadTab(tabId)
                .then(rec => {
                    if (rec && !store.has(tabId) && (removals.get(tabId) ?? 0) === gen) {
                        store.hydrate(tabId, rec);
                    }
                })
                .catch(noop) // Best effort: behave like a fresh worker
                .finally(() => {
                    loading.delete(tabId);
                });
            loading.set(tabId, p);
        }

        return p;
    }

    const persist = (tabId: number) => {
        const rec = store.serialize(tabId);
        if (rec) {
            void deps.saveTab?.(tabId, rec)?.catch(noop);
        }
    };

    const push = (tabId: number) => {
        const state = store.state(tabId);
        for (const p of ports.get(tabId) ?? []) {
            p.postMessage({kind: 'state', state});
        }
    };

    /**
  Delivers this tab's highlights (empty when disabled, no review, or a review persisted before highlights existed).
  */
    async function sendHighlights(tabId: number): Promise<void> {
        if (!deps.sendToTab) {
            return;
        }

        let isEnabled: boolean;
        try {
            const settings = await deps.getSettings();
            isEnabled = settings.highlightInEditor;
        } catch {
            return;
        }

        const {review} = store.state(tabId);
        const message: WorkerToTab = review && typeof review.reviewedCode === 'string'
            ? {
                kind: 'highlights', reviewedCode: review.reviewedCode, reviewedAt: review.reviewedAt, items: isEnabled ? issueItems(review) : [],
            }
            : {
                kind: 'highlights', reviewedCode: '', reviewedAt: 0, items: [],
            };
        try {
            await deps.sendToTab(tabId, message);
        } catch {
            // Tab without the relay (e.g. a non-Rustpad tab)
        }
    }

    /**
  Lines refer to the review the worker holds for the tab; the bridge drops it unless that review's highlights are what it holds.
  */
    function sendReveal(tabId: number, start: number, end: number): void {
        const {review} = store.state(tabId);
        if (!review || typeof review.reviewedCode !== 'string') {
            return; // No review, or one persisted before highlights existed: nothing to map lines against
        }

        void deps.sendToTab?.(tabId, {
            kind: 'reveal', reviewedAt: review.reviewedAt, start, end,
        })?.catch(noop);
    }

    const cancelTimer = (tabId: number) => {
        if (timers.has(tabId)) {
            clearT(timers.get(tabId));
        }

        timers.delete(tabId);
    };

    function schedule(tabId: number, idleMs: number) {
        timers.set(
            tabId,
            setT(() => {
                timers.delete(tabId);
                if (!store.has(tabId)) {
                    return;
                }

                const st = store.state(tabId);
                // An in-flight analysis reschedules itself on completion if a newer version exists.
                if (!st.snapshot || st.status === 'analyzing' || st.review?.reviewedVersionId === st.snapshot.versionId) {
                    return;
                }

                void analyze(tabId);
            }, idleMs),
        );
    }

    async function analyze(tabId: number): Promise<void> {
        cancelTimer(tabId);
        await ensureLoaded(tabId);
        const begun = store.beginAnalysis(tabId, now());
        push(tabId);
        if ('skip' in begun) {
            return;
        }

        let result;
        let auto: Settings | null = null;
        try {
            const s = await deps.getSettings();
            auto = s;
            result = await deps.reviewCode(begun.snapshot, begun.ctx, {
                apiKey: activeApiKey(s),
                model: s.model,
                baseUrl: s.baseUrl,
                reasoningEffort: s.reasoningEffort,
                cacheKey: `cic-tab-${tabId}`,
                onPhase(p) {
                    if (store.setPhase(tabId, begun.requestId, p, now())) {
                        push(tabId);
                    }
                },
            });
        } catch (error) {
            result = {kind: 'network' as const, message: error instanceof Error ? error.message : String(error)};
        }

        if (!store.finishAnalysis(tabId, begun.requestId, result)) {
            return;
        }

        persist(tabId);
        push(tabId);
        if (!('kind' in result)) {
            void sendHighlights(tabId);
        }

        // A newer version arrived mid-flight and its idle timer already fired: pick it up now.
        const cur = store.state(tabId);
        if (auto?.autoAnalyze && !timers.has(tabId) && cur.snapshot && cur.snapshot.versionId !== begun.snapshot.versionId) {
            schedule(tabId, auto.autoIdleMs);
        }
    }

    async function onRelayMessage(message: RelayMessage, tabId: number): Promise<void> {
        const gen = removals.get(tabId) ?? 0;
        await ensureLoaded(tabId);
        if ((removals.get(tabId) ?? 0) !== gen) {
            return;
        } // Tab was closed while its record loaded

        if (message.kind === 'no-editor') {
            store.onNoEditor(tabId);
            persist(tabId);
            cancelTimer(tabId);
            push(tabId);
            return;
        }

        if (message.kind === 'hello') {
            await sendHighlights(tabId);
            return;
        }

        store.onSnapshot(tabId, message.snapshot);
        persist(tabId);
        cancelTimer(tabId);
        push(tabId);
        let s: Settings;
        try {
            s = await deps.getSettings();
        } catch {
            return;
        }

        if (!s.autoAnalyze || !store.has(tabId)) {
            return;
        } // Tab may have been removed while loading

        cancelTimer(tabId); // A newer snapshot may have arrived while settings loaded
        schedule(tabId, s.autoIdleMs);
    }

    async function subscribePanel(port: PortLike, previous: number | null, id: number): Promise<void> {
        if (previous !== null) {
            ports.get(previous)?.delete(port);
        }

        await ensureLoaded(id);
        if (!ports.has(id)) {
            ports.set(id, new Set());
        }

        ports.get(id)!.add(port);
        if (store.state(id).problem === '' && deps.loadProblem) {
            try {
                const saved = await deps.loadProblem(id);
                if (saved !== undefined && saved !== '' && store.state(id).problem === '') {
                    store.setProblem(id, saved);
                }
            } catch {
                // Best effort: fall through and post the state without the saved problem
            }
        }

        port.postMessage({kind: 'state', state: store.state(id)});
        await sendHighlights(id);
    }

    /**
  Auto-analyze turned on: tabs whose current code has no review yet get the usual idle timer.
  */
    function scheduleUnreviewed(idleMs: number): void {
        for (const id of store.ids()) {
            const st = store.state(id);
            if (!timers.has(id) && st.snapshot && st.status !== 'analyzing' && st.review?.reviewedVersionId !== st.snapshot.versionId) {
                schedule(id, idleMs);
            }
        }
    }

    async function resendHighlights(): Promise<void> {
        // After a worker restart the store only knows tabs touched since; open pads may still show markings.
        const open = await deps.queryPadTabs?.().catch(() => []) ?? [];
        const ids = new Set([...store.ids(), ...open]);
        await Promise.all([...ids].map(async id => {
            await ensureLoaded(id);
            await sendHighlights(id);
        }));
    }

    /**
  The options page saves settings straight to storage; the worker reacts to the stored change.
  Values missing on either side (first save, older records) count as their defaults.
  */
    async function onSettingsChanged(previous: Partial<Settings> | undefined, next: Partial<Settings> | undefined): Promise<void> {
        const before = {...DEFAULT_SETTINGS, ...previous};
        const after = {...DEFAULT_SETTINGS, ...next};
        if (before.autoAnalyze !== after.autoAnalyze) {
            if (after.autoAnalyze) {
                scheduleUnreviewed(after.autoIdleMs);
            } else {
                for (const id of timers.keys()) {
                    cancelTimer(id);
                }
            }
        }

        if (before.highlightInEditor !== after.highlightInEditor) {
            await resendHighlights();
        }
    }

    function setProblem(tabId: number, text: string): void {
        store.setProblem(tabId, text);
        void deps.saveProblem?.(tabId, text)?.catch(noop);
        push(tabId);
    }

    async function onTabMessage(tabId: number, m: Exclude<PanelToWorker, {kind: 'subscribe' | 'ping'}>): Promise<void> {
        switch (m.kind) {
            case 'analyze': {
                await analyze(tabId);
                break;
            }

            case 'set-problem': {
                setProblem(tabId, m.text);
                break;
            }

            case 'reveal': {
                sendReveal(tabId, m.start, m.end);
                break;
            }
        }
    }

    function onPanelConnect(port: PortLike): void {
        let tabId: number | null = null;
        const handle = async (m: PanelToWorker) => {
            if (m.kind === 'subscribe') {
                const previous = tabId;
                tabId = m.tabId;
                await subscribePanel(port, previous, m.tabId);
                return;
            }

            if (tabId === null || m.kind === 'ping') {
                return;
            } // Ping only keeps the worker alive

            await onTabMessage(tabId, m);
        };

        port.onMessage.addListener(m => {
            handle(m).catch(noop);
        });
        port.onDisconnect.addListener(() => {
            if (tabId !== null) {
                ports.get(tabId)?.delete(port);
            }
        });
    }

    function onTabRemoved(tabId: number): void {
        removals.set(tabId, (removals.get(tabId) ?? 0) + 1);
        loading.delete(tabId);
        cancelTimer(tabId);
        ports.delete(tabId);
        store.drop(tabId);
        void deps.removeProblem?.(tabId)?.catch(noop);
        void deps.removeTab?.(tabId)?.catch(noop);
    }

    return {
        onRelayMessage, onPanelConnect, onTabRemoved, onSettingsChanged,
    };
}

// eslint-disable-next-line unicorn/no-optional-chaining-on-undeclared-variable -- the typeof check guards the bare `chrome` reference
if (typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id)) {
    const key = (tabId: number) => `problem:${tabId}`;
    const tabKey = (tabId: number) => `tab:${tabId}`;
    const bg = createBackground({
        store: new TabStore(),
        getSettings,
        reviewCode,
        async sendToTab(tabId, m) {
            await chrome.tabs.sendMessage(tabId, m).catch(noop);
        },
        async queryPadTabs() {
            const settings = await getSettings();
            return openPadTabIds(settings.customOrigins, chrome);
        },
        async loadProblem(tabId) {
            const items = await chrome.storage.session.get(key(tabId));
            return items[key(tabId)] as string | undefined;
        },
        saveProblem: (tabId, text) => chrome.storage.session.set({[key(tabId)]: text}),
        removeProblem: tabId => chrome.storage.session.remove(key(tabId)),
        async loadTab(tabId) {
            const items = await chrome.storage.session.get(tabKey(tabId));
            return items[tabKey(tabId)] as PersistedTab | undefined;
        },
        saveTab: (tabId, rec) => chrome.storage.session.set({[tabKey(tabId)]: rec}),
        removeTab: tabId => chrome.storage.session.remove(tabKey(tabId)),
    });
    chrome.runtime.onMessage.addListener((message: RelayMessage, sender) => {
        if (sender.tab?.id !== undefined) {
            void bg.onRelayMessage(message, sender.tab.id);
        }
    });
    chrome.runtime.onConnect.addListener(port => {
        if (port.name === 'panel') {
            bg.onPanelConnect(port);
        }
    });
    chrome.tabs.onRemoved.addListener(tabId => {
        bg.onTabRemoved(tabId);
    });
    // Register the bridge/relay content scripts for user-added self-hosted Rustpad origins.
    const sync = async () => {
        const settings = await getSettings();
        return syncContentScripts(settings.customOrigins, chrome).catch(noop);
    };

    chrome.runtime.onInstalled.addListener(() => {
        void sync();
        // Pads already open at install/update time never got the content scripts.
        void getSettings().then(async s => injectIntoOpenTabs(s.customOrigins, chrome)).catch(noop);
    });
    chrome.runtime.onStartup.addListener(() => {
        void sync();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') {
            return;
        }

        void sync();
        if (!('settings' in changes)) {
            return;
        }

        // Auto-analyze and highlight toggles are saved by the options page; react here.
        const {oldValue, newValue} = changes.settings;
        void bg.onSettingsChanged(oldValue as Partial<Settings> | undefined, newValue as Partial<Settings> | undefined).catch(noop);
    });
    chrome.permissions.onRemoved.addListener(() => {
        void sync();
    });
    void chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: true});
}
