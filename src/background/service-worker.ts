import {
    DEFAULT_SETTINGS,
    SETTINGS_KEY,
    activeApiKey,
    getSettings,
    type Settings,
} from '../settings.js';
import {reviewCode} from '../review/client.js';
import {safeMessage} from '../review/output.js';
import {PACKS_KEY, getPacks} from '../packs.js';
import type {Pack} from '../shared/pack.js';
import type {
    PanelState,
    PanelToWorker,
    RelayMessage,
    Snapshot,
    WorkerToPanel,
    WorkerToTab,
} from '../shared/types.js';
import {noop} from '../shared/noop.js';
import {issueItems} from '../shared/highlights.js';
import {isPadUrl} from '../shared/origins.js';
import {AutoScheduler} from './auto-scheduler.js';
import {TabStore, isReviewOf, type PersistedTab} from './store.js';
import {injectIntoOpenTabs, openPadTabIds, syncContentScripts} from './origins.js';
import {createHistoryRecorder, type HistoryRecorder} from './history.js';

export type PortLike = {
    postMessage(m: WorkerToPanel): void;
    onMessage: {addListener(cb: (m: PanelToWorker) => void): void};
    onDisconnect: {addListener(cb: () => void): void};
};

export type PadRecord = {problem: string; packId?: string};

type Deps = {
    store: TabStore;
    getSettings: () => Promise<Settings>;
    reviewCode: typeof reviewCode;
    sendToTab?: (tabId: number, m: WorkerToTab) => Promise<void>;
    // Open Rustpad tabs (rustpad.io + granted custom origins), including ones this worker has not seen since it started.
    queryPadTabs?: () => Promise<number[]>;
    now?: () => number;
    setTimeout?: (cb: () => void, ms: number) => unknown;
    clearTimeout?: (h: unknown) => void;
    loadPad?: (padUrl: string) => Promise<PadRecord | undefined>;
    savePad?: (padUrl: string, rec: PadRecord) => Promise<void>;
    // The imported question packs (src/packs.ts), read at review time and on subscribe.
    getPacks?: () => Promise<Pack[]>;
    // MV3 kills the worker after ~30 s idle: per-tab state is mirrored to storage and restored lazily.
    loadTab?: (tabId: number) => Promise<PersistedTab | undefined>;
    saveTab?: (tabId: number, rec: PersistedTab) => Promise<void>;
    removeTab?: (tabId: number) => Promise<void>;
    // Local code history (src/background/history.ts); best effort, never blocks the panel.
    history?: Pick<HistoryRecorder, 'snapshot' | 'startSession' | 'review' | 'forgetTab'>;
};

type TabRuntime = {
    ports: Set<PortLike>;
    aborts: Set<AbortController>;
    loading: Promise<void> | undefined;
    needsNewSession: boolean; // New question picked while the pad was empty: start History session on next code
};

export function createBackground(deps: Deps) {
    const {store} = deps;
    const setT = deps.setTimeout ?? ((cb, ms) => setTimeout(cb, ms));
    const clearT = deps.clearTimeout ?? (h => {
        clearTimeout(h as ReturnType<typeof setTimeout>);
    });
    const now = deps.now ?? Date.now;
    const tabs = new Map<number, TabRuntime>();
    // Kept separate and never pruned on tab close so in-flight loads/reviews cannot resurrect a removed tab.
    const removals = new Map<number, number>();
    let isAutoOn = false; // Settings.autoAnalyze as last read
    let isHighlightOn = DEFAULT_SETTINGS.highlightInEditor; // Settings.highlightInEditor as last read
    let hasSettings = false;
    let packs: Pack[] = []; // The stored packs as last read; a tab's pack id resolves against these

    const runtime = (tabId: number): TabRuntime => {
        let rt = tabs.get(tabId);
        if (!rt) {
            rt = {
                ports: new Set(), aborts: new Set(), loading: undefined, needsNewSession: false,
            };
            tabs.set(tabId, rt);
        }

        return rt;
    };

    const pruneRuntime = (tabId: number) => {
        const rt = tabs.get(tabId);
        if (rt?.ports.size === 0 && rt.aborts.size === 0 && rt.loading === undefined && !rt.needsNewSession) {
            tabs.delete(tabId);
        }
    };

    const abortInFlight = (tabId: number) => {
        const rt = tabs.get(tabId);
        if (rt === undefined || rt.aborts.size === 0) {
            return;
        }

        const controllers = [...rt.aborts];
        rt.aborts.clear();
        for (const controller of controllers) {
            controller.abort();
        }
    };

    async function refreshPacks(): Promise<void> {
        try {
            packs = await deps.getPacks?.() ?? [];
        } catch {
            // Keep the last known packs
        }
    }

    const generation = (tabId: number) => removals.get(tabId) ?? 0;
    const hasPanel = (tabId: number) => (tabs.get(tabId)?.ports.size ?? 0) > 0;
    const post = (tabId: number, message: WorkerToTab) => {
        void deps.sendToTab?.(tabId, message)?.catch(noop);
    };

    /**
    The settings, or undefined when they can't be read. Every read refreshes `isAutoOn` and `isHighlightOn`.
    */
    async function readSettings(): Promise<Settings | undefined> {
        try {
            const settings = await deps.getSettings();
            isAutoOn = settings.autoAnalyze;
            isHighlightOn = settings.highlightInEditor;
            hasSettings = true;
            return settings;
        } catch {
            return undefined; // Keep the last known setting
        }
    }

    /**
    Restores this tab's persisted record once per worker lifetime, before any message mutates the tab.
    */
    function ensureLoaded(tabId: number): Promise<void> {
        if (store.has(tabId) || !deps.loadTab) {
            return Promise.resolve();
        }

        const rt = runtime(tabId);
        if (!rt.loading) {
            const gen = generation(tabId);
            const p = deps
                .loadTab(tabId)
                .then(rec => {
                    if (rec && !store.has(tabId) && generation(tabId) === gen) {
                        store.hydrate(tabId, rec);
                    }
                })
                .catch(noop) // Best effort: behave like a fresh worker
                .finally(() => {
                    if (rt.loading === p) {
                        rt.loading = undefined;
                    }

                    pruneRuntime(tabId);
                });
            rt.loading = p;
        }

        return rt.loading;
    }

    const persist = (tabId: number) => {
        const rec = store.serialize(tabId);
        if (rec) {
            void deps.saveTab?.(tabId, rec)?.catch(noop);
        }
    };

    /**
    Auto-analyze owes this tab a review: its code changed since the review (or has none), is not empty and did not just fail.
    It spends requests only on a tab a side panel shows: closing the panel or switching tabs pauses it, and coming back
    reviews the latest code. Window focus does not matter (the pad may sit on another screen).
    */
    function isAutoOwed(tabId: number): boolean {
        if (!isAutoOn || !store.isArmed(tabId) || !hasPanel(tabId)) {
            return false;
        }

        const {snapshot, review} = store.peek(tabId);
        return snapshot !== null
            && snapshot.code.trim() !== ''
            && !(review && isReviewOf(review, snapshot))
            && !scheduler.isBackedOff(tabId, snapshot.code);
    }

    const scheduler = new AutoScheduler({
        now,
        setTimeout: setT,
        clearTimeout: clearT,
        isOwed: isAutoOwed,
        isAnalyzing: tabId => store.peek(tabId).isAnalyzing,
        onTrigger(tabId) {
            void analyze(tabId, true);
        },
    });

    function autoStatus(tabId: number): PanelState['auto'] {
        if (!isAutoOn) {
            return 'off';
        }

        const {snapshot} = store.peek(tabId);
        return snapshot !== null && scheduler.isBackedOff(tabId, snapshot.code) ? 'backed-off' : 'on';
    }

    const panelState = (tabId: number): PanelState => ({...store.state(tabId, packs), auto: autoStatus(tabId)});

    const push = (tabId: number) => {
        const set = tabs.get(tabId)?.ports;
        if (!set || set.size === 0) {
            return;
        }

        const state = panelState(tabId);
        for (const p of set) {
            try {
                p.postMessage({kind: 'state', state});
            } catch {
                set.delete(p); // Disconnected port: drop it so it never breaks later pushes or wedges analyze()
            }
        }

        if (set.size > 0) {
            return;
        }

        pruneRuntime(tabId);
        scheduler.consider(tabId);
    };

    /**
    Delivers this tab's highlights (empty when disabled, no review, or a review persisted before highlights existed).
    */
    function postHighlights(tabId: number): void {
        if (!deps.sendToTab) {
            return;
        }

        const {review} = store.peek(tabId);
        const message: WorkerToTab = review
            ? {
                kind: 'highlights', reviewedCode: review.reviewedCode, reviewedAt: review.reviewedAt, items: isHighlightOn ? issueItems(review) : [],
            }
            : {
                kind: 'highlights', reviewedCode: '', reviewedAt: 0, items: [],
            };
        post(tabId, message);
    }

    /**
    Lines refer to the review the worker holds for the tab; the bridge drops it unless that review's highlights are what it holds.
    */
    function sendReveal(tabId: number, start: number, end: number): void {
        const {review} = store.peek(tabId);
        if (!review) {
            return; // Nothing to map lines against
        }

        post(tabId, {
            kind: 'reveal', reviewedAt: review.reviewedAt, start, end,
        });
    }

    /**
    The panel row under the pointer or focus (`start` null clears). Like a reveal, tagged with the review the
    worker holds; only sent while highlighting in the editor is on. A clear always goes out at once.
    */
    function sendHover(tabId: number, start: number | null, end?: number): void {
        const {review} = store.peek(tabId);
        if (start === null) {
            post(tabId, {kind: 'hover', reviewedAt: review?.reviewedAt ?? 0, start: null});
            return;
        }

        if (end === undefined || !review || !isHighlightOn) {
            return;
        }

        post(tabId, {
            kind: 'hover', reviewedAt: review.reviewedAt, start, end,
        });
    }

    async function analyze(tabId: number, isAuto = false): Promise<void> {
        scheduler.cancel(tabId);
        const gen = generation(tabId);
        await ensureLoaded(tabId);
        if (generation(tabId) !== gen) {
            return;
        }

        const begun = store.beginAnalysis(tabId, now(), isAuto);
        push(tabId);
        if ('skip' in begun) {
            return;
        }

        scheduler.noteStart(tabId);
        const packId = store.packId(tabId);
        const controller = new AbortController();
        const rt = runtime(tabId);
        rt.aborts.add(controller);
        let result;
        try {
            // Packs are read only now, once the tab shows as analyzing, so no second review can start meanwhile.
            const [s] = await Promise.all([deps.getSettings(), refreshPacks()]);
            if (controller.signal.aborted) {
                return;
            }

            isAutoOn = s.autoAnalyze;
            isHighlightOn = s.highlightInEditor;
            hasSettings = true;
            const ctx = {...begun.ctx, pack: packs.find(p => p.id === packId) ?? null};
            result = await deps.reviewCode(begun.snapshot, ctx, {
                apiKey: activeApiKey(s),
                model: s.model,
                baseUrl: s.baseUrl,
                reasoningEffort: s.reasoningEffort,
                scale: s.scoreScale,
                cacheKey: `cic-tab-${tabId}`,
                signal: controller.signal,
                onPhase(p) {
                    if (store.setPhase(tabId, begun.requestId, p)) {
                        push(tabId);
                    }
                },
            });
        } catch (error) {
            result = {kind: 'network' as const, message: safeMessage(error)};
        } finally {
            rt.aborts.delete(controller);
            pruneRuntime(tabId);
        }

        if (!store.finishAnalysis(tabId, begun.requestId, result, now())) {
            return;
        }

        scheduler.noteResult(tabId, begun.snapshot.code, 'kind' in result);
        persist(tabId);
        scheduler.consider(tabId); // Changes that arrived mid-flight
        push(tabId);
        if ('kind' in result) {
            return;
        }

        postHighlights(tabId);
        void deps.history?.review(tabId, result, begun.snapshot, begun.ctx.problem).catch(noop);
    }

    /**
    Times a code change for the auto-analyze pause and cap. A pad's first snapshot is no change: opening a pad
    reviews it right away.
    */
    function noteChange(tabId: number, next: Snapshot): void {
        const {snapshot: previous} = store.peek(tabId);
        if (!previous || previous.code === next.code) {
            return;
        }

        scheduler.noteChange(tabId);
    }

    function resetForPadChange(tabId: number): void {
        // Another pad, another interview: as for another question, the old pad's reviews do not carry over.
        scheduler.resetForPad(tabId);
        store.resetForQuestion(tabId);
        const rt = tabs.get(tabId);
        if (rt) {
            rt.needsNewSession = false;
        }

        abortInFlight(tabId);
        postHighlights(tabId);
    }

    function recordArmedSnapshot(tabId: number, snapshot: Snapshot, padUrl?: string): void {
        if (!store.isArmed(tabId)) {
            return;
        }

        const {problem} = store.peek(tabId);
        const rt = tabs.get(tabId);
        if (rt?.needsNewSession && snapshot.code.trim() !== '') {
            rt.needsNewSession = false;
            pruneRuntime(tabId);
            void deps.history?.startSession(tabId, snapshot, {padUrl, problem}).catch(noop);
            return;
        }

        void deps.history?.snapshot(tabId, snapshot, {padUrl, problem}).catch(noop);
    }

    async function onRelayMessage(message: RelayMessage, tabId: number, padUrl?: string): Promise<void> {
        const gen = generation(tabId);
        await ensureLoaded(tabId);
        if (generation(tabId) !== gen) {
            return;
        } // Tab was closed while its record loaded

        if (message.kind === 'no-editor') {
            store.onNoEditor(tabId);
            persist(tabId);
            scheduler.cancel(tabId);
            push(tabId);
            return;
        }

        if (message.kind === 'hello') {
            if (!hasSettings && !(await readSettings())) {
                return;
            }

            postHighlights(tabId);
            return;
        }

        const {padUrl: previousPad} = store.peek(tabId);
        const isPadChange = previousPad !== null && padUrl !== undefined && padUrl !== '' && padUrl !== previousPad;
        if (!isPadChange) {
            noteChange(tabId, message.snapshot);
        }

        store.onSnapshot(tabId, message.snapshot, padUrl);
        const currentPad = store.peek(tabId).padUrl;
        if (currentPad !== null && currentPad !== previousPad) {
            if (previousPad !== null) {
                resetForPadChange(tabId);
            }

            await loadPadProblem(tabId, currentPad, previousPad === null);
            if (generation(tabId) !== gen) {
                return;
            }
        }

        // A panel left open on a non-pad tab arms nothing; the tab is armed once it turns out to be a pad.
        if (!store.isArmed(tabId) && hasPanel(tabId)) {
            store.arm(tabId);
        }

        recordArmedSnapshot(tabId, message.snapshot, padUrl);
        persist(tabId);
        await readSettings();
        if (!store.has(tabId)) {
            return;
        } // Tab was removed while settings loaded

        scheduler.consider(tabId);
        push(tabId);
    }

    // The whole pad record, so saving the problem never drops the pack (or the other way round).
    function savePadRecord(tabId: number): void {
        const {padUrl, problem} = store.peek(tabId);
        const packId = store.packId(tabId);
        if (padUrl !== null) {
            void deps.savePad?.(padUrl, packId === null ? {problem} : {problem, packId})?.catch(noop);
        }
    }

    // Show the pad's saved problem and pack in the tab. A missing record clears them, except for a pad the tab has
    // only just learned of, where what was typed or chosen is kept (and saved if the pad has nothing yet).
    async function loadPadProblem(tabId: number, padUrl: string, shouldKeepTyped: boolean): Promise<void> {
        if (!deps.loadPad) {
            return;
        }

        try {
            const record = await deps.loadPad(padUrl);
            if (!store.has(tabId) || store.peek(tabId).padUrl !== padUrl) {
                return;
            } // Closed or moved on while loading

            const saved = record?.problem ?? '';
            const savedPack = record?.packId ?? null;
            if (!shouldKeepTyped) {
                store.setProblem(tabId, saved);
                store.setPack(tabId, savedPack);
                return;
            }

            const hasTyped = store.peek(tabId).problem !== '';
            const hasPack = store.packId(tabId) !== null;
            if (saved === '' && savedPack === null) {
                if (hasTyped || hasPack) {
                    savePadRecord(tabId);
                }

                return;
            }

            if (!hasTyped) {
                store.setProblem(tabId, saved);
            }

            if (!hasPack) {
                store.setPack(tabId, savedPack);
            }
        } catch {
            // Best effort. After a pad change the old pad's problem and pack must not carry over (or be saved under
            // the new key), so clear them as for a pad with no record; a pad the tab has just learned of keeps its own.
            if (!shouldKeepTyped && store.has(tabId) && store.peek(tabId).padUrl === padUrl) {
                store.setProblem(tabId, '');
                store.setPack(tabId, null);
            }
        }
    }

    function didArmPad(id: number): boolean {
        const {padUrl, snapshot} = store.peek(id);
        return (padUrl !== null || snapshot !== null) && store.arm(id);
    }

    function armAndRecordInitial(id: number): void {
        if (!didArmPad(id)) {
            return;
        }

        persist(id);
        const {snapshot, padUrl, problem} = store.peek(id);
        if (snapshot) {
            void deps.history?.snapshot(id, snapshot, {padUrl: padUrl ?? undefined, problem}).catch(noop);
        }
    }

    async function subscribePanel(port: PortLike, previous: number | null, id: number, isLive: () => boolean): Promise<void> {
        if (previous !== null) {
            tabs.get(previous)?.ports.delete(port);
            pruneRuntime(previous);
            scheduler.consider(previous); // No panel shows it any more: its pending review is cancelled
        }

        const gen = generation(id);
        const isStillValid = () => isLive() && generation(id) === gen;
        // Independent reads run in parallel; packs & settings are needed before the first state push.
        await Promise.all([ensureLoaded(id), refreshPacks(), readSettings()]);
        if (!isStillValid()) {
            return;
        }

        const {padUrl, problem} = store.peek(id);
        if (padUrl !== null && problem === '') {
            await loadPadProblem(id, padUrl, true);
            if (!isStillValid()) {
                return;
            }
        }

        runtime(id).ports.add(port);
        // Opening the copilot on a pad is what allows its code to be sent for review or recorded; the flag outlives the panel.
        // Deferred until the subscription is live so a cancelled/disconnected subscribe never arms the tab silently.
        armAndRecordInitial(id);
        scheduler.consider(id); // The panel shows this tab now: review what auto-analyze owes it
        try {
            port.postMessage({kind: 'state', state: panelState(id)});
        } catch {
            tabs.get(id)?.ports.delete(port);
            pruneRuntime(id);
            scheduler.consider(id);
            return;
        }

        if (hasSettings) {
            postHighlights(id);
        }
    }

    async function resendHighlights(): Promise<void> {
        // After a worker restart the store only knows tabs touched since; open pads may still show markings.
        const open = await deps.queryPadTabs?.().catch(() => []) ?? [];
        const ids = new Set([...store.ids(), ...open]);
        await Promise.all([...ids].map(async id => {
            await ensureLoaded(id);
            postHighlights(id);
        }));
    }

    /**
    Packs imported or deleted on the Options page: open panels show the change (a deleted pack becomes none).
    */
    async function onPacksChanged(): Promise<void> {
        await refreshPacks();
        for (const [id, rt] of tabs) {
            if (rt.ports.size > 0) {
                push(id);
            }
        }
    }

    /**
    The options page saves settings straight to storage; the worker reacts to the stored change.
    Values missing on either side (first save, older records) count as their defaults.
    */
    async function onSettingsChanged(previous: Partial<Settings> | undefined, next: Partial<Settings> | undefined): Promise<void> {
        const before = {...DEFAULT_SETTINGS, ...previous};
        const after = {...DEFAULT_SETTINGS, ...next};
        if (before.autoAnalyze !== after.autoAnalyze) {
            isAutoOn = after.autoAnalyze;
            for (const id of store.ids()) {
                scheduler.consider(id); // On: review unreviewed code; off: cancel pending starts
                push(id);
            }
        }

        if (before.highlightInEditor === after.highlightInEditor) {
            return;
        }

        isHighlightOn = after.highlightInEditor;
        hasSettings = true;
        await resendHighlights();
    }

    function setProblem(tabId: number, text: string): void {
        store.setProblem(tabId, text);
        savePadRecord(tabId);
        push(tabId);
    }

    // Choosing a pack fills in its problem; None keeps the problem as it is. Another question starts over:
    // the tab's reviews are cleared and, if it had any, History opens a new session from the current code.
    async function setPack(tabId: number, packId: string | null): Promise<void> {
        const gen = generation(tabId);
        let pack: Pack | undefined;
        if (packId !== null) {
            await refreshPacks();
            if (generation(tabId) !== gen) {
                return;
            } // Tab closed while packs loaded

            pack = packs.find(p => p.id === packId);
            if (!pack) {
                return;
            } // Deleted since the panel listed it
        }

        const isNewQuestion = packId !== null && packId !== store.packId(tabId);
        if (pack) {
            store.setProblem(tabId, pack.problem);
        }

        const hadReviews = store.peek(tabId).review !== null;
        if (isNewQuestion) {
            store.resetForQuestion(tabId);
            scheduler.clearFailed(tabId);
            abortInFlight(tabId);
        }

        store.setPack(tabId, packId);
        const {snapshot, padUrl, problem} = store.peek(tabId);
        if (isNewQuestion && hadReviews) {
            if (snapshot && snapshot.code.trim() !== '') {
                const rt = tabs.get(tabId);
                if (rt) {
                    rt.needsNewSession = false;
                }

                void deps.history?.startSession(tabId, snapshot, {padUrl: padUrl ?? undefined, problem}).catch(noop);
            } else {
                // Pad is empty now: open the new History session once the candidate writes code for the new question.
                runtime(tabId).needsNewSession = true;
            }
        }

        persist(tabId);
        savePadRecord(tabId);
        if (isNewQuestion) {
            postHighlights(tabId);
            scheduler.consider(tabId);
        }

        push(tabId);
    }

    async function onTabMessage(tabId: number, m: Exclude<PanelToWorker, {kind: 'subscribe' | 'ping' | 'hover'}>): Promise<void> {
        switch (m.kind) {
            case 'analyze': {
                await analyze(tabId);
                break;
            }

            case 'set-problem': {
                setProblem(tabId, m.text);
                break;
            }

            case 'set-pack': {
                await setPack(tabId, m.packId);
                break;
            }

            case 'reveal': {
                sendReveal(tabId, m.start, m.end);
                break;
            }

            case 'ask': {
                if (store.setAsked(tabId, m.question, m.asked)) {
                    persist(tabId);
                    push(tabId);
                }

                break;
            }
        }
    }

    function onPanelConnect(port: PortLike): void {
        let tabId: number | null = null;
        let hoveredTab: number | null = null; // The tab this panel last highlighted a hovered row in
        let isDisconnected = false;
        let subSeq = 0;
        const clearHover = () => {
            if (hoveredTab === null) {
                return;
            }

            sendHover(hoveredTab, null);
            hoveredTab = null;
        };

        const handle = async (m: PanelToWorker) => {
            if (isDisconnected) {
                return;
            }

            if (m.kind === 'subscribe') {
                const previous = tabId;
                tabId = m.tabId;
                const seq = ++subSeq;
                if (previous !== m.tabId) {
                    clearHover();
                }

                await subscribePanel(port, previous, m.tabId, () => !isDisconnected && seq === subSeq);
                return;
            }

            if (tabId === null || m.kind === 'ping') {
                return;
            } // Ping only keeps the worker alive

            if (m.kind === 'hover') {
                if (m.start === null) {
                    clearHover();
                } else {
                    hoveredTab = tabId;
                    sendHover(tabId, m.start, m.end);
                }

                return;
            }

            await onTabMessage(tabId, m);
        };

        port.onMessage.addListener(m => {
            handle(m).catch(noop);
        });
        port.onDisconnect.addListener(() => {
            isDisconnected = true;
            subSeq++;
            if (tabId !== null) {
                tabs.get(tabId)?.ports.delete(port);
                pruneRuntime(tabId);
                scheduler.consider(tabId); // Panel closed: pause the tab's reviews
            }

            clearHover(); // Panel closed or reloaded: no row is hovered any more
        });
    }

    function clearTabState(tabId: number): void {
        removals.set(tabId, generation(tabId) + 1);
        const rt = tabs.get(tabId);
        if (rt) {
            rt.loading = undefined;
            rt.needsNewSession = false;
            abortInFlight(tabId);
        }

        scheduler.clearTab(tabId);
        store.drop(tabId);
        deps.history?.forgetTab(tabId);
        void deps.removeTab?.(tabId)?.catch(noop);
    }

    function onTabRemoved(tabId: number): void {
        clearTabState(tabId);
        tabs.delete(tabId);
    }

    /**
    A tab navigated away from all pad sites: drop its pad state and tell any open panel it is now on no pad.
    */
    function onTabLeftPad(tabId: number): void {
        clearTabState(tabId);
        push(tabId);
        pruneRuntime(tabId);
    }

    const hasTab = (tabId: number) => store.has(tabId);

    return {
        onRelayMessage, onPanelConnect, onTabRemoved, onTabLeftPad, onSettingsChanged, onPacksChanged, hasPanel, hasTab,
    };
}

/**
Live pad URL for a relay message. Prefer `sender.tab.url`: on SPAs like rustpad.io that assign `#<padId>`
after load, Chrome's `sender.url` stays at the initial URL without the fragment, while `sender.tab.url`
carries the live URL including `#<padId>`.
*/
export function senderPadUrl(sender: {url?: string; tab?: {url?: string}}): string | undefined {
    return sender.tab?.url ?? sender.url;
}

export type SidePanelApi = {
    setOptions(options: {tabId?: number; path?: string; enabled?: boolean}): Promise<void>;
    open(options: {tabId: number}): Promise<void>;
};

/**
Opens or closes a tab-specific side panel on action click. `open()` is invoked synchronously in the same tick
as `setOptions()` (without awaiting) so Chrome preserves the user gesture required by `sidePanel.open()`.
*/
export function toggleTabSidePanel(tabId: number, isOpen: boolean, sidePanel: SidePanelApi): void {
    if (isOpen) {
        void sidePanel.setOptions({tabId, enabled: false}).catch(noop);
        return;
    }

    void sidePanel.setOptions({tabId, path: `sidepanel.html?tab=${tabId}&panel=1`, enabled: true}).catch(noop);
    void sidePanel.open({tabId}).catch(noop);
}

/**
A storage read kept until `reset()`: settings and packs change only through storage, whose change event resets them.
Each caller gets its own copy. A failed read is not kept.
*/
export function cachedRead<T>(read: () => Promise<T>): {get(): Promise<T>; reset(): void} {
    let cached: Promise<T> | undefined;
    return {
        async get() {
            cached ??= read().catch((error: unknown) => {
                cached = undefined;
                throw error;
            });
            return structuredClone(await cached);
        },
        reset() {
            cached = undefined;
        },
    };
}

// eslint-disable-next-line unicorn/no-optional-chaining-on-undeclared-variable -- the typeof check guards the bare `chrome` reference
if (typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id)) {
    const settingsCache = cachedRead(getSettings);
    const packsCache = cachedRead(getPacks);
    const readSettings = settingsCache.get;
    const padKey = (padUrl: string) => `pad:${padUrl}`;
    const tabKey = (tabId: number) => `tab:${tabId}`;
    const history = createHistoryRecorder({
        storage: chrome.storage.local,
        async isEnabled() {
            const settings = await readSettings();
            return settings.recordHistory;
        },
        async padUrlOf(tabId) {
            const tab = await chrome.tabs.get(tabId);
            return tab.url;
        },
    });
    void history.prune().catch(noop); // Retention: every worker start, and at most daily on write
    const navSeq = new Map<number, number>();
    const bg = createBackground({
        store: new TabStore(),
        getSettings: readSettings,
        reviewCode,
        async sendToTab(tabId, m) {
            await chrome.tabs.sendMessage(tabId, m).catch(noop);
        },
        async queryPadTabs() {
            const settings = await readSettings();
            return openPadTabIds(settings.customOrigins, chrome);
        },
        async loadPad(padUrl) {
            const items = await chrome.storage.session.get(padKey(padUrl));
            return items[padKey(padUrl)] as PadRecord | undefined;
        },
        savePad: (padUrl, rec) => chrome.storage.session.set({[padKey(padUrl)]: rec}),
        getPacks: packsCache.get,
        async loadTab(tabId) {
            const items = await chrome.storage.session.get(tabKey(tabId));
            return items[tabKey(tabId)] as PersistedTab | undefined;
        },
        saveTab: (tabId, rec) => chrome.storage.session.set({[tabKey(tabId)]: rec}),
        removeTab: tabId => chrome.storage.session.remove(tabKey(tabId)),
        history,
    });
    chrome.runtime.onMessage.addListener((message: RelayMessage, sender) => {
        if (sender.tab?.id !== undefined) {
            void bg.onRelayMessage(message, sender.tab.id, senderPadUrl(sender));
        }
    });
    chrome.runtime.onConnect.addListener(port => {
        if (port.name === 'panel') {
            bg.onPanelConnect(port);
        }
    });
    chrome.tabs.onRemoved.addListener(tabId => {
        navSeq.delete(tabId);
        bg.onTabRemoved(tabId);
    });
    const leavePad = (tabId: number) => {
        const hadPad = bg.hasTab(tabId);
        bg.onTabLeftPad(tabId);
        if (hadPad) {
            void chrome.sidePanel.setOptions({tabId, enabled: false}).catch(noop);
        }
    };

    // Without the broad "tabs" permission, Chrome omits `change.url` and `tab.url` whenever a tab navigates
    // outside granted host permissions — so `tab.url === undefined` on a navigation already means it left all pads.
    chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
        if (change.url === undefined && change.status !== 'loading') {
            return;
        }

        const seq = (navSeq.get(tabId) ?? 0) + 1;
        navSeq.set(tabId, seq);
        const currentUrl = change.url ?? tab.url;
        if (currentUrl === undefined) {
            leavePad(tabId);
            return;
        }

        void readSettings().then(settings => {
            if (navSeq.get(tabId) === seq && !isPadUrl(currentUrl, settings.customOrigins)) {
                leavePad(tabId);
            }
        }).catch(noop);
    });
    // Register the bridge/relay content scripts for user-added self-hosted Rustpad origins.
    const sync = async () => {
        const settings = await readSettings();
        return syncContentScripts(settings.customOrigins, chrome).catch(noop);
    };

    chrome.runtime.onInstalled.addListener(() => {
        void readSettings().then(s => {
            void syncContentScripts(s.customOrigins, chrome).catch(noop);
            // Pads already open at install/update time never got the content scripts.
            void injectIntoOpenTabs(s.customOrigins, chrome).catch(noop);
        }).catch(noop);
    });
    chrome.runtime.onStartup.addListener(() => {
        void sync();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || (!Object.hasOwn(changes, PACKS_KEY) && !Object.hasOwn(changes, SETTINGS_KEY))) {
            return;
        }

        if (Object.hasOwn(changes, PACKS_KEY)) {
            packsCache.reset();
            void bg.onPacksChanged().catch(noop);
        }

        if (!Object.hasOwn(changes, SETTINGS_KEY)) {
            return;
        }

        settingsCache.reset();
        // Auto-analyze and highlight toggles are saved by the options page; react here.
        const {oldValue, newValue} = changes[SETTINGS_KEY];
        // Only a change to the custom origins affects which pads get the content scripts.
        if (JSON.stringify((oldValue as Partial<Settings> | undefined)?.customOrigins) !== JSON.stringify((newValue as Partial<Settings> | undefined)?.customOrigins)) {
            void sync();
        }

        void bg.onSettingsChanged(oldValue as Partial<Settings> | undefined, newValue as Partial<Settings> | undefined).catch(noop);
    });
    chrome.permissions.onRemoved.addListener(() => {
        void sync();
    });
    chrome.action.onClicked.addListener(tab => {
        if (tab.id !== undefined) {
            toggleTabSidePanel(tab.id, bg.hasPanel(tab.id), chrome.sidePanel);
        }
    });
    // Tab-specific side panels only: disabled globally so switching to another tab hides the sidebar automatically.
    void chrome.sidePanel.setOptions({enabled: false}).catch(noop);
    void chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: false}).catch(noop);
}
