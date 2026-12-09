import {
    AUTO_MAX_WAIT_MS,
    AUTO_SETTLE_MS,
    AUTO_SPACING_MS,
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
import {HISTORY_KEY_PREFIX} from '../history/storage.js';
import {TabStore, isReviewOf, type PersistedTab} from './store.js';
import {injectIntoOpenTabs, openPadTabIds, syncContentScripts} from './origins.js';
import {createHistoryRecorder, type HistoryRecorder} from './history.js';

export type PortLike = {
    postMessage(m: WorkerToPanel): void;
    onMessage: {addListener(cb: (m: PanelToWorker) => void): void};
    onDisconnect: {addListener(cb: () => void): void};
};

export type PadRecord = {problem: string; packId?: string};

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

export function createBackground(deps: Deps) {
    const {store} = deps;
    const setT = deps.setTimeout ?? ((cb, ms) => setTimeout(cb, ms));
    const clearT = deps.clearTimeout ?? (h => {
        clearTimeout(h as ReturnType<typeof setTimeout>);
    });
    const now = deps.now ?? Date.now;
    const ports = new Map<number, Set<PortLike>>();
    const timers = new Map<number, unknown>(); // Pending auto-analyze start per tab
    const lastStart = new Map<number, number>(); // Last review start per tab (auto or manual), for the spacing
    const lastChange = new Map<number, number>(); // When the tab's code last changed, for the pause
    const pendingSince = new Map<number, number>(); // The first change not yet in a started review, for the cap
    const failedCode = new Map<number, string>(); // Code whose last review failed: not retried automatically
    const aborts = new Map<number, Set<AbortController>>(); // In-flight review requests per tab, aborted on close/reset
    const needsNewSession = new Set<number>(); // New question picked while the pad was empty: start History session on next code
    let isAutoOn = false; // Settings.autoAnalyze as last read
    let packs: Pack[] = []; // The stored packs as last read; a tab's pack id resolves against these

    const abortInFlight = (tabId: number) => {
        const controllers = aborts.get(tabId);
        if (!controllers) {
            return;
        }

        aborts.delete(tabId);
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

    const removals = new Map<number, number>(); // Bumped on tab removal so in-flight loads don't resurrect the tab
    const generation = (tabId: number) => removals.get(tabId) ?? 0;
    const hasPanel = (tabId: number) => (ports.get(tabId)?.size ?? 0) > 0;
    const post = (tabId: number, message: WorkerToTab) => {
        void deps.sendToTab?.(tabId, message)?.catch(noop);
    };

    /**
  The settings, or undefined when they can't be read. Every read also refreshes `isAutoOn`.
  */
    async function readSettings(): Promise<Settings | undefined> {
        try {
            const settings = await deps.getSettings();
            isAutoOn = settings.autoAnalyze;
            return settings;
        } catch {
            return undefined; // Keep the last known setting
        }
    }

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
            const gen = generation(tabId);
            p = deps
                .loadTab(tabId)
                .then(rec => {
                    if (rec && !store.has(tabId) && generation(tabId) === gen) {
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
        return snapshot !== null && snapshot.code.trim() !== '' && !(review && isReviewOf(review, snapshot)) && failedCode.get(tabId) !== snapshot.code;
    }

    function autoStatus(tabId: number): PanelState['auto'] {
        if (!isAutoOn) {
            return 'off';
        }

        const {snapshot} = store.peek(tabId);
        return snapshot !== null && failedCode.get(tabId) === snapshot.code ? 'backed-off' : 'on';
    }

    const panelState = (tabId: number): PanelState => ({...store.state(tabId, packs), auto: autoStatus(tabId)});

    const push = (tabId: number) => {
        const set = ports.get(tabId);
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

        ports.delete(tabId);
        considerAuto(tabId);
    };

    /**
  Delivers this tab's highlights (empty when disabled, no review, or a review persisted before highlights existed).
  */
    async function sendHighlights(tabId: number): Promise<void> {
        if (!deps.sendToTab) {
            return;
        }

        const settings = await readSettings();
        if (!settings) {
            return;
        }

        const isEnabled = settings.highlightInEditor;
        const {review} = store.peek(tabId);
        const message: WorkerToTab = review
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
        const {review} = store.peek(tabId);
        if (!review) {
            return; // Nothing to map lines against
        }

        post(tabId, {
            kind: 'reveal', reviewedAt: review.reviewedAt, start, end,
        });
    }

    const hoverSeq = new Map<number, number>(); // Bumped per hover message: only the latest one is delivered

    /**
  The panel row under the pointer or focus (`start` null clears). Like a reveal, tagged with the review the
  worker holds; only sent while highlighting in the editor is on. A clear always goes out at once.
  */
    async function sendHover(tabId: number, start: number | null, end?: number): Promise<void> {
        const seq = (hoverSeq.get(tabId) ?? 0) + 1;
        hoverSeq.set(tabId, seq);
        const {review} = store.peek(tabId);
        if (start === null) {
            post(tabId, {kind: 'hover', reviewedAt: review?.reviewedAt ?? 0, start: null});
            return;
        }

        if (end === undefined || !review) {
            return;
        }

        // Unreadable, off, or a newer hover (or clear) came in while settings loaded.
        const settings = await readSettings();
        if (!settings?.highlightInEditor || hoverSeq.get(tabId) !== seq) {
            return;
        }

        post(tabId, {
            kind: 'hover', reviewedAt: review.reviewedAt, start, end,
        });
    }

    const cancelTimer = (tabId: number) => {
        if (timers.has(tabId)) {
            clearT(timers.get(tabId));
        }

        timers.delete(tabId);
    };

    /**
  Starts an automatic review when one is owed and due: the code has been unchanged for AUTO_SETTLE_MS (or a change
  has waited AUTO_MAX_WAIT_MS), and AUTO_SPACING_MS have passed since the last start. Otherwise it schedules itself for
  that moment; each change reschedules it. A running review is never joined by a second one (its completion calls
  this again), and the start always takes the latest snapshot.
  */
    function considerAuto(tabId: number): void {
        if (!isAutoOwed(tabId)) {
            cancelTimer(tabId);
            return;
        }

        if (store.peek(tabId).isAnalyzing) {
            return;
        }

        const settledAt = Math.min(
            (lastChange.get(tabId) ?? -Infinity) + AUTO_SETTLE_MS,
            (pendingSince.get(tabId) ?? -Infinity) + AUTO_MAX_WAIT_MS,
        );
        const wait = Math.max((lastStart.get(tabId) ?? -Infinity) + AUTO_SPACING_MS, settledAt) - now();
        cancelTimer(tabId);
        if (wait <= 0) {
            void analyze(tabId, true);
            return;
        }

        timers.set(tabId, setT(() => {
            timers.delete(tabId);
            considerAuto(tabId);
        }, wait));
    }

    async function analyze(tabId: number, isAuto = false): Promise<void> {
        cancelTimer(tabId);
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

        lastStart.set(tabId, now());
        pendingSince.delete(tabId); // Changes from here on wait for the next start
        const packId = store.packId(tabId);
        const controller = new AbortController();
        let controllers = aborts.get(tabId);
        if (!controllers) {
            controllers = new Set();
            aborts.set(tabId, controllers);
        }

        controllers.add(controller);
        let result;
        try {
            // Packs are read only now, once the tab shows as analyzing, so no second review can start meanwhile.
            const [s] = await Promise.all([deps.getSettings(), refreshPacks()]);
            if (controller.signal.aborted) {
                return;
            }

            isAutoOn = s.autoAnalyze;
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
                    if (store.setPhase(tabId, begun.requestId, p, now())) {
                        push(tabId);
                    }
                },
            });
        } catch (error) {
            result = {kind: 'network' as const, message: safeMessage(error)};
        } finally {
            controllers.delete(controller);
            if (controllers.size === 0 && aborts.get(tabId) === controllers) {
                aborts.delete(tabId);
            }
        }

        if (!store.finishAnalysis(tabId, begun.requestId, result, now())) {
            return;
        }

        if ('kind' in result) {
            failedCode.set(tabId, begun.snapshot.code); // Back off: no automatic retry until the code changes
        } else {
            failedCode.delete(tabId);
        }

        persist(tabId);
        considerAuto(tabId); // Changes that arrived mid-flight
        push(tabId);
        if ('kind' in result) {
            return;
        }

        void sendHighlights(tabId);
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

        lastChange.set(tabId, now());
        if (!pendingSince.has(tabId)) {
            pendingSince.set(tabId, now());
        }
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
            cancelTimer(tabId);
            push(tabId);
            return;
        }

        if (message.kind === 'hello') {
            await sendHighlights(tabId);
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
                // Another pad, another interview: as for another question, the old pad's reviews do not carry over.
                cancelTimer(tabId);
                store.resetForQuestion(tabId);
                failedCode.delete(tabId);
                lastChange.delete(tabId);
                pendingSince.delete(tabId);
                needsNewSession.delete(tabId);
                abortInFlight(tabId);
                void sendHighlights(tabId);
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

        if (store.isArmed(tabId)) {
            const {problem} = store.peek(tabId);
            if (needsNewSession.has(tabId) && message.snapshot.code.trim() !== '') {
                needsNewSession.delete(tabId);
                void deps.history?.startSession(tabId, message.snapshot, {padUrl, problem}).catch(noop);
            } else {
                void deps.history?.snapshot(tabId, message.snapshot, {padUrl, problem}).catch(noop);
            }
        }

        persist(tabId);
        await readSettings();
        if (!store.has(tabId)) {
            return;
        } // Tab was removed while settings loaded

        considerAuto(tabId);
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
            ports.get(previous)?.delete(port);
            considerAuto(previous); // No panel shows it any more: its pending review is cancelled
        }

        const gen = generation(id);
        const isStillValid = () => isLive() && generation(id) === gen;
        await ensureLoaded(id);
        if (!isStillValid()) {
            return;
        }

        // Before the port can receive a push: a restarted worker has no packs yet and would show the pack as none.
        await refreshPacks();
        if (!isStillValid()) {
            return;
        }

        const {padUrl} = store.peek(id);
        if (padUrl !== null && store.peek(id).problem === '') {
            await loadPadProblem(id, padUrl, true);
            if (!isStillValid()) {
                return;
            }
        }

        await readSettings(); // A restarted worker has not read it yet
        if (!isStillValid()) {
            return;
        }

        if (!ports.has(id)) {
            ports.set(id, new Set());
        }

        ports.get(id)!.add(port);
        // Opening the copilot on a pad is what allows its code to be sent for review or recorded; the flag outlives the panel.
        // Deferred until the subscription is live so a cancelled/disconnected subscribe never arms the tab silently.
        armAndRecordInitial(id);
        considerAuto(id); // The panel shows this tab now: review what auto-analyze owes it
        try {
            port.postMessage({kind: 'state', state: panelState(id)});
        } catch {
            ports.get(id)?.delete(port);
            considerAuto(id);
            return;
        }

        await sendHighlights(id);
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
  Packs imported or deleted on the Options page: open panels show the change (a deleted pack becomes none).
  */
    async function onPacksChanged(): Promise<void> {
        await refreshPacks();
        for (const id of ports.keys()) {
            push(id);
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
                considerAuto(id); // On: review unreviewed code; off: cancel pending starts
                push(id);
            }
        }

        if (before.highlightInEditor !== after.highlightInEditor) {
            await resendHighlights();
        }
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
            failedCode.delete(tabId);
            abortInFlight(tabId);
        }

        store.setPack(tabId, packId);
        const {snapshot, padUrl, problem} = store.peek(tabId);
        if (isNewQuestion && hadReviews) {
            if (snapshot && snapshot.code.trim() !== '') {
                needsNewSession.delete(tabId);
                void deps.history?.startSession(tabId, snapshot, {padUrl: padUrl ?? undefined, problem}).catch(noop);
            } else {
                // Pad is empty now: open the new History session once the candidate writes code for the new question.
                needsNewSession.add(tabId);
            }
        }

        persist(tabId);
        savePadRecord(tabId);
        if (isNewQuestion) {
            void sendHighlights(tabId);
            considerAuto(tabId);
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

            void sendHover(hoveredTab, null);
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
                    await sendHover(tabId, m.start, m.end);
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
                ports.get(tabId)?.delete(port);
                considerAuto(tabId); // Panel closed: pause the tab's reviews
            }

            clearHover(); // Panel closed or reloaded: no row is hovered any more
        });
    }

    function clearTabState(tabId: number): void {
        removals.set(tabId, generation(tabId) + 1);
        loading.delete(tabId);
        cancelTimer(tabId);
        abortInFlight(tabId);
        lastStart.delete(tabId);
        lastChange.delete(tabId);
        pendingSince.delete(tabId);
        failedCode.delete(tabId);
        needsNewSession.delete(tabId);
        hoverSeq.delete(tabId);
        store.drop(tabId);
        deps.history?.forgetTab(tabId);
        void deps.removeTab?.(tabId)?.catch(noop);
    }

    function onTabRemoved(tabId: number): void {
        clearTabState(tabId);
        ports.delete(tabId);
    }

    /**
    A tab navigated away from all pad sites: drop its pad state and tell any open panel it is now on no pad.
    */
    function onTabLeftPad(tabId: number): void {
        clearTabState(tabId);
        push(tabId);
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
        void sync();
        // Pads already open at install/update time never got the content scripts.
        void readSettings().then(async s => injectIntoOpenTabs(s.customOrigins, chrome)).catch(noop);
    });
    chrome.runtime.onStartup.addListener(() => {
        void sync();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        // History writes (one per recorded snapshot) don't affect content scripts or settings.
        if (area !== 'local' || Object.keys(changes).every(k => k.startsWith(HISTORY_KEY_PREFIX))) {
            return;
        }

        if (Object.hasOwn(changes, PACKS_KEY)) {
            packsCache.reset();
            void bg.onPacksChanged().catch(noop);
        }

        if (!(Object.hasOwn(changes, SETTINGS_KEY))) {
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
