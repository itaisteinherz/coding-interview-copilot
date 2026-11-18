import { describe, expect, it, vi } from "vitest";
import { createBackground, type PortLike } from "../src/background/service-worker";
import { TabStore } from "../src/background/store";
import { DEFAULT_SETTINGS, type Settings } from "../src/settings";
import type { PanelToWorker, Review, Snapshot, WorkerToPanel } from "../src/shared/types";

const snap = (versionId: number): Snapshot => ({ code: "x = 1", language: "python", versionId, capturedAt: 0 });
const review = (v: number): Review => ({
  score: 4, scoreRationale: "", issues: [], questions: [], reviewedVersionId: v, reviewedAt: 0, servedBy: "m",
});
const flush = () => new Promise((r) => setImmediate(r));

function fakePort() {
  let onMsg: (m: PanelToWorker) => void = () => {};
  let onDis: () => void = () => {};
  const sent: WorkerToPanel[] = [];
  const port: PortLike = {
    postMessage: (m) => void sent.push(m),
    onMessage: { addListener: (cb) => void (onMsg = cb) },
    onDisconnect: { addListener: (cb) => void (onDis = cb) },
  };
  return { port, sent, send: (m: PanelToWorker) => onMsg(m), disconnect: () => onDis() };
}

function setup(settings: Partial<Settings> = {}, rc = vi.fn(async (s: Snapshot) => review(s.versionId))) {
  const store = new TabStore();
  const timers: { cb: () => void; ms: number; cleared: boolean }[] = [];
  const cfg: Settings = { ...DEFAULT_SETTINGS, apiKey: "k", ...settings };
  const bg = createBackground({
    store,
    getSettings: async () => cfg,
    saveSettings: vi.fn(async (p: Partial<Settings>) => void Object.assign(cfg, p)),
    reviewCode: rc as never,
    setTimeout: (cb, ms) => timers.push({ cb, ms, cleared: false }) - 1,
    clearTimeout: (h) => void (timers[h as number].cleared = true),
  });
  const live = () => timers.filter((t) => !t.cleared);
  return { bg, store, rc, timers, live, cfg };
}

describe("service worker", () => {
  it("analyze calls reviewCode with snapshot, ctx and settings, and pushes state", async () => {
    const { bg, rc } = setup({ model: "m1" });
    await bg.onRelayMessage({ kind: "snapshot", snapshot: snap(3) }, 7);
    const p = fakePort();
    bg.onPanelConnect(p.port);
    p.send({ kind: "subscribe", tabId: 7 });
    await flush();
    expect(p.sent.at(-1)!.state.status).toBe("ready");
    p.send({ kind: "set-problem", text: "prob" });
    p.send({ kind: "analyze" });
    await flush();
    expect(rc).toHaveBeenCalledWith(snap(3), { problem: "prob", previousQuestions: [] }, { apiKey: "k", model: "m1" });
    const states = p.sent.map((m) => m.state.status);
    expect(states).toContain("analyzing");
    expect(p.sent.at(-1)!.state.review?.reviewedVersionId).toBe(3);
  });

  it("passes through a no-key error without extra handling", async () => {
    const rc = vi.fn(async () => ({ kind: "no-key" as const, message: "no key" }));
    const { bg } = setup({ apiKey: "" }, rc as never);
    await bg.onRelayMessage({ kind: "snapshot", snapshot: snap(1) }, 1);
    const p = fakePort();
    bg.onPanelConnect(p.port);
    p.send({ kind: "subscribe", tabId: 1 });
    p.send({ kind: "analyze" });
    await flush();
    expect(p.sent.at(-1)!.state.status).toBe("error");
    expect(p.sent.at(-1)!.state.error?.kind).toBe("no-key");
  });

  it("stops pushing to a disconnected port", async () => {
    const { bg } = setup();
    const p = fakePort();
    bg.onPanelConnect(p.port);
    p.send({ kind: "subscribe", tabId: 1 });
    await flush();
    p.disconnect();
    const n = p.sent.length;
    await bg.onRelayMessage({ kind: "snapshot", snapshot: snap(1) }, 1);
    expect(p.sent.length).toBe(n);
  });

  it("restores problem from session storage on subscribe", async () => {
    const store = new TabStore();
    const bg = createBackground({
      store, getSettings: async () => DEFAULT_SETTINGS, saveSettings: async () => {}, reviewCode: vi.fn() as never,
      loadProblem: async () => "saved",
    });
    const p = fakePort();
    bg.onPanelConnect(p.port);
    p.send({ kind: "subscribe", tabId: 2 });
    await flush();
    expect(p.sent.at(-1)!.state.problem).toBe("saved");
  });

  describe("auto-analyze", () => {
    it("fires after autoIdleMs only when on and version differs", async () => {
      const { bg, rc, live } = setup({ autoAnalyze: true, autoIdleMs: 5000 });
      await bg.onRelayMessage({ kind: "snapshot", snapshot: snap(1) }, 1);
      expect(live()).toHaveLength(1);
      expect(live()[0].ms).toBe(5000);
      live()[0].cb();
      await flush();
      expect(rc).toHaveBeenCalledTimes(1);
      // same version again: timer fires but nothing to do
      await bg.onRelayMessage({ kind: "snapshot", snapshot: snap(1) }, 1);
      live()[0].cb();
      await flush();
      expect(rc).toHaveBeenCalledTimes(1);
    });

    it("does not schedule when autoAnalyze is off", async () => {
      const { bg, live } = setup({ autoAnalyze: false });
      await bg.onRelayMessage({ kind: "snapshot", snapshot: snap(1) }, 1);
      expect(live()).toHaveLength(0);
    });

    it("a new snapshot resets the timer", async () => {
      const { bg, timers, live } = setup({ autoAnalyze: true });
      await bg.onRelayMessage({ kind: "snapshot", snapshot: snap(1) }, 1);
      await bg.onRelayMessage({ kind: "snapshot", snapshot: snap(2) }, 1);
      expect(timers).toHaveLength(2);
      expect(timers[0].cleared).toBe(true);
      expect(live()).toHaveLength(1);
    });

    it("set-auto saves the setting; tab removal clears timer", async () => {
      const { bg, live, cfg } = setup({ autoAnalyze: true });
      await bg.onRelayMessage({ kind: "snapshot", snapshot: snap(1) }, 1);
      bg.onTabRemoved(1);
      expect(live()).toHaveLength(0);
      const p = fakePort();
      bg.onPanelConnect(p.port);
      p.send({ kind: "subscribe", tabId: 1 });
      p.send({ kind: "set-auto", enabled: false });
      await flush();
      expect(cfg.autoAnalyze).toBe(false);
    });
  });
});
