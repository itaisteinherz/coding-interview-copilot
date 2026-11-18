import type { BridgeMessage } from "../shared/types";
import { findActiveModel, type Disposable, type ModelLike, type MonacoLike } from "./find-model";

const POLL_MS = 1000;
const POLL_LIMIT_MS = 30_000;

/**
 * Read-only bridge (MAIN world). Observes Monaco via getters and listeners and
 * posts snapshots to the content script. Returns a function that stops it.
 */
export function startBridge(
  win: Window & { monaco?: MonacoLike },
  opts: { debounceMs?: number } = {},
): () => void {
  const debounceMs = opts.debounceMs ?? 750;
  const origin = win.location.origin;
  let stopped = false;
  let monaco: MonacoLike | null = null;
  let model: ModelLike | null = null;
  let modelSubs: Disposable[] = [];
  let createSub: Disposable | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let reattachTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  const post = (msg: BridgeMessage) => win.postMessage(msg, origin);

  const postSnapshot = () => {
    if (!model || model.isDisposed()) return;
    post({
      source: "rustpad-copilot-bridge",
      type: "snapshot",
      snapshot: {
        code: model.getValue(),
        language: model.getLanguageId(),
        versionId: model.getVersionId(),
        capturedAt: Date.now(),
      },
    });
  };

  const schedulePost = () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(postSnapshot, debounceMs);
  };

  const scheduleReattach = () => {
    clearTimeout(reattachTimer);
    // onWillDispose fires before the model is flagged disposed; look again next tick.
    reattachTimer = setTimeout(attach, 0);
  };

  const clearModelSubs = () => {
    modelSubs.forEach((s) => s.dispose());
    modelSubs = [];
  };

  function attach(): void {
    if (stopped || !monaco) return;
    const next = findActiveModel(monaco);
    if (next === model && (!next || !next.isDisposed())) return;
    clearModelSubs();
    clearTimeout(debounceTimer);
    model = next;
    if (!next) return;
    modelSubs = [next.onDidChangeContent(schedulePost), next.onWillDispose(scheduleReattach)];
    clearInterval(pollTimer);
    postSnapshot();
  }

  const connect = (m: MonacoLike) => {
    monaco = m;
    createSub = m.editor.onDidCreateModel(() => attach());
    attach();
  };

  const stop = () => {
    stopped = true;
    clearModelSubs();
    createSub?.dispose();
    createSub = null;
    clearTimeout(debounceTimer);
    clearTimeout(reattachTimer);
    clearInterval(pollTimer);
  };

  if (win.monaco) {
    connect(win.monaco);
  }
  if (!model) {
    let waited = 0;
    pollTimer = setInterval(() => {
      waited += POLL_MS;
      if (!monaco && win.monaco) connect(win.monaco);
      else if (monaco) attach();
      if (model) return;
      if (waited >= POLL_LIMIT_MS) {
        clearInterval(pollTimer);
        post({ source: "rustpad-copilot-bridge", type: "no-editor" });
      }
    }, POLL_MS);
  }
  return stop;
}

if (typeof chrome === "undefined" || !chrome.runtime?.id) {
  startBridge(window as Window & { monaco?: MonacoLike });
}
