import { getSettings, saveSettings, type Settings } from "../settings";
import { reviewCode } from "../review/client";
import type { PanelToWorker, RelayMessage, WorkerToPanel } from "../shared/types";
import { TabStore } from "./store";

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

  async function analyze(tabId: number): Promise<void> {
    cancelTimer(tabId);
    const begun = store.beginAnalysis(tabId);
    if ("skip" in begun) {
      push(tabId);
      return;
    }
    push(tabId);
    const s = await deps.getSettings();
    let result;
    try {
      result = await deps.reviewCode(begun.snapshot, begun.ctx, { apiKey: s.apiKey, model: s.model });
    } catch (e) {
      result = { kind: "network" as const, message: e instanceof Error ? e.message : String(e) };
    }
    if (store.finishAnalysis(tabId, begun.requestId, result)) push(tabId);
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
    const s = await deps.getSettings();
    if (!s.autoAnalyze) return;
    cancelTimer(tabId); // a newer snapshot may have arrived while settings loaded
    timers.set(
      tabId,
      setT(() => {
        timers.delete(tabId);
        const st = store.state(tabId);
        if (!st.snapshot || st.status === "analyzing") return;
        if (st.review && st.review.reviewedVersionId === st.snapshot.versionId) return;
        void analyze(tabId);
      }, s.autoIdleMs),
    );
  }

  function onPanelConnect(port: PortLike): void {
    let tabId: number | null = null;
    port.onMessage.addListener((m) => {
      void (async () => {
        if (m.kind === "subscribe") {
          if (tabId !== null) ports.get(tabId)?.delete(port);
          tabId = m.tabId;
          if (!ports.has(tabId)) ports.set(tabId, new Set());
          ports.get(tabId)!.add(port);
          if (store.state(tabId).problem === "" && deps.loadProblem) {
            const saved = await deps.loadProblem(tabId);
            if (saved && store.state(tabId).problem === "") store.setProblem(tabId, saved);
          }
          port.postMessage({ kind: "state", state: store.state(tabId) });
          return;
        }
        if (tabId === null) return;
        if (m.kind === "analyze") await analyze(tabId);
        else if (m.kind === "set-problem") {
          store.setProblem(tabId, m.text);
          void deps.saveProblem?.(tabId, m.text);
          push(tabId);
        } else if (m.kind === "set-auto") {
          await deps.saveSettings({ autoAnalyze: m.enabled });
          if (!m.enabled) cancelTimer(tabId);
        }
      })();
    });
    port.onDisconnect.addListener(() => {
      if (tabId !== null) ports.get(tabId)?.delete(port);
    });
  }

  function onTabRemoved(tabId: number): void {
    cancelTimer(tabId);
    ports.delete(tabId);
    store.drop(tabId);
    void deps.removeProblem?.(tabId);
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
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}
