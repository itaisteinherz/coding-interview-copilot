import { getSettings } from "../settings";
import type { PanelState, PanelToWorker, WorkerToPanel } from "../shared/types";
import { render, syncControls } from "./render";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const controls = { analyze: $<HTMLButtonElement>("analyze"), problem: $<HTMLTextAreaElement>("problem") };
const auto = $<HTMLInputElement>("auto");
const result = $("result");

const NO_PAD: PanelState = { status: "no-pad", snapshot: null, review: null, error: null, stale: false, problem: "" };

let port: chrome.runtime.Port | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

function show(state: PanelState): void {
  render(result, state);
  syncControls(controls, state);
}

function send(m: PanelToWorker): void {
  try {
    port?.postMessage(m);
  } catch {
    // port is gone; the reconnect logic will re-subscribe
  }
}

async function connect(): Promise<void> {
  clearTimeout(reconnectTimer);
  const old = port;
  port = null;
  old?.disconnect(); // explicit disconnect does not fire onDisconnect on this side
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) {
    show(NO_PAD);
    return;
  }
  const p = chrome.runtime.connect({ name: "panel" });
  port = p;
  p.onMessage.addListener((m: WorkerToPanel) => {
    if (port === p && m.kind === "state") show(m.state);
  });
  p.onDisconnect.addListener(() => {
    if (port !== p) return;
    port = null;
    reconnectTimer = setTimeout(() => void connect(), 500); // service worker restarted
  });
  p.postMessage({ kind: "subscribe", tabId: tab.id } satisfies PanelToWorker);
}

controls.analyze.addEventListener("click", () => send({ kind: "analyze" }));
auto.addEventListener("change", () => send({ kind: "set-auto", enabled: auto.checked }));

let problemTimer: ReturnType<typeof setTimeout> | undefined;
controls.problem.addEventListener("input", () => {
  clearTimeout(problemTimer);
  problemTimer = setTimeout(() => send({ kind: "set-problem", text: controls.problem.value }), 500);
});

chrome.tabs.onActivated.addListener((info) => {
  chrome.windows.getCurrent().then((w) => {
    if (w.id === info.windowId) void connect();
  });
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== "complete") return;
  chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => {
    if (t?.id === tabId) void connect();
  });
});

void getSettings().then((s) => {
  auto.checked = s.autoAnalyze;
});
void connect();
