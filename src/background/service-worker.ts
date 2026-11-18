import { activeApiKey, getSettings, saveSettings, type Settings } from "../settings";
import { reviewCode } from "../review/client";
import type { PanelToWorker, RelayMessage, WorkerToPanel } from "../shared/types";
import { TabStore } from "./store";
import { syncContentScripts } from "./origins";

export type PortLike = {
  postMessage(m: WorkerToPanel): void;
  onMessage: { addListener(cb: (m: PanelToWorker) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
};

export type Deps = {
  store: TabStore;
  getSettings: () => Promise<Settings>;
  saveSettings: (p: Partial<Settings>) => Promise<void>;
  reviewCode: typeof reviewCode;
  now?: () => number;
  setTimeout?: (cb: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
  loadProblem?: (tabId: number) => Promise<string | undefined>;
  saveProblem?: (tabId: number, text: string) => Promise<void>;
  removeProblem?: (tabId: number) => Promise<void>;
};

export function createBackground(deps: Deps) {
  const { store } = deps;
  const setT = deps.setTimeout ?? ((cb, ms) => setTimeout(cb, ms));
  const clearT = deps.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const ports = new Map<number, Set<PortLike>>();
  const timers = new Map<number, unknown>();

  const push = (tabId: number) => {
    const state = store.state(tabId);
    for (const p of ports.get(tabId) ?? []) p.postMessage({ kind: "state", state });
  };

  const cancelTimer = (tabId: number) => {
    if (timers.has(tabId)) clearT(timers.get(tabId));
    timers.delete(tabId);
  };

  function schedule(tabId: number, idleMs: number) {
    timers.set(
      tabId,
      setT(() => {
        timers.delete(tabId);
        if (!store.has(tabId)) return;
        const st = store.state(tabId);
        // An in-flight analysis reschedules itself on completion if a newer version exists.
        if (!st.snapshot || st.status === "analyzing") return;
        if (st.review && st.review.reviewedVersionId === st.snapshot.versionId) return;
        void analyze(tabId);
      }, idleMs),
    );
  }

  async function analyze(tabId: number): Promise<void> {
    cancelTimer(tabId);
    const begun = store.beginAnalysis(tabId);
    push(tabId);
    if ("skip" in begun) return;
    let result;
    let auto: Settings | null = null;
    try {
      const s = await deps.getSettings();
      auto = s;
      result = await deps.reviewCode(begun.snapshot, begun.ctx, { apiKey: activeApiKey(s), model: s.model, baseUrl: s.baseUrl });
    } catch (e) {
      result = { kind: "network" as const, message: e instanceof Error ? e.message : String(e) };
    }
    if (!store.finishAnalysis(tabId, begun.requestId, result)) return;
    push(tabId);
    // A newer version arrived mid-flight and its idle timer already fired: pick it up now.
    const cur = store.state(tabId);
    if (auto?.autoAnalyze && !timers.has(tabId) && cur.snapshot && cur.snapshot.versionId !== begun.snapshot.versionId) {
      schedule(tabId, auto.autoIdleMs);
    }
  }

  async function onRelayMessage(msg: RelayMessage, tabId: number): Promise<void> {
    if (msg.kind === "no-editor") {
      store.onNoEditor(tabId);
      cancelTimer(tabId);
      push(tabId);
      return;
    }
    store.onSnapshot(tabId, msg.snapshot);
    cancelTimer(tabId);
    push(tabId);
    let s: Settings;
    try {
      s = await deps.getSettings();
    } catch {
      return;
    }
    if (!s.autoAnalyze || !store.has(tabId)) return; // tab may have been removed while loading
    cancelTimer(tabId); // a newer snapshot may have arrived while settings loaded
    schedule(tabId, s.autoIdleMs);
  }

  function onPanelConnect(port: PortLike): void {
    let tabId: number | null = null;
    const handle = async (m: PanelToWorker) => {
      if (m.kind === "subscribe") {
        if (tabId !== null) ports.get(tabId)?.delete(port);
        const id = (tabId = m.tabId);
        if (!ports.has(id)) ports.set(id, new Set());
        ports.get(id)!.add(port);
        if (store.state(id).problem === "" && deps.loadProblem) {
          try {
            const saved = await deps.loadProblem(id);
            if (saved && store.state(id).problem === "") store.setProblem(id, saved);
          } catch {
            // best effort: fall through and post the state without the saved problem
          }
        }
        port.postMessage({ kind: "state", state: store.state(id) });
        return;
      }
      if (tabId === null) return;
      if (m.kind === "analyze") await analyze(tabId);
      else if (m.kind === "set-problem") {
        store.setProblem(tabId, m.text);
        void deps.saveProblem?.(tabId, m.text)?.catch(() => {});
        push(tabId);
      } else if (m.kind === "set-auto") {
        await deps.saveSettings({ autoAnalyze: m.enabled });
        if (!m.enabled) for (const id of [...timers.keys()]) cancelTimer(id);
      }
    };
    port.onMessage.addListener((m) => {
      handle(m).catch(() => {});
    });
    port.onDisconnect.addListener(() => {
      if (tabId !== null) ports.get(tabId)?.delete(port);
    });
  }

  function onTabRemoved(tabId: number): void {
    cancelTimer(tabId);
    ports.delete(tabId);
    store.drop(tabId);
    void deps.removeProblem?.(tabId)?.catch(() => {});
  }

  return { onRelayMessage, onPanelConnect, onTabRemoved };
}

if (typeof chrome !== "undefined" && chrome.runtime?.id) {
  const key = (tabId: number) => `problem:${tabId}`;
  const bg = createBackground({
    store: new TabStore(),
    getSettings,
    saveSettings,
    reviewCode,
    loadProblem: async (tabId) => ((await chrome.storage.session.get(key(tabId)))[key(tabId)] as string | undefined),
    saveProblem: (tabId, text) => chrome.storage.session.set({ [key(tabId)]: text }),
    removeProblem: (tabId) => chrome.storage.session.remove(key(tabId)),
  });
  chrome.runtime.onMessage.addListener((msg: RelayMessage, sender) => {
    if (sender.tab?.id !== undefined) void bg.onRelayMessage(msg, sender.tab.id);
  });
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === "panel") bg.onPanelConnect(port as unknown as PortLike);
  });
  chrome.tabs.onRemoved.addListener((tabId) => bg.onTabRemoved(tabId));
  // Register the bridge/relay content scripts for user-added self-hosted Rustpad origins.
  const sync = async () => syncContentScripts((await getSettings()).customOrigins, chrome).catch(() => {});
  chrome.runtime.onInstalled.addListener(() => void sync());
  chrome.runtime.onStartup.addListener(() => void sync());
  chrome.storage.onChanged.addListener((_c, area) => {
    if (area === "local") void sync();
  });
  chrome.permissions.onRemoved.addListener(() => void sync());
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}
