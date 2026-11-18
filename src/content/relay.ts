import type { RelayMessage } from "../shared/types";
import { claimOnce } from "../shared/once";
import { isBridgeMessage } from "./validate";

/**
 * Content-script relay (isolated world). Forwards validated bridge messages to
 * the extension. Returns a function that stops it.
 */
export function startRelay(win: Window, send: (msg: RelayMessage) => Promise<unknown> | void): () => void {
  const release = claimOnce(win, "__rustpadCopilotRelay");
  if (!release) return () => {};
  const forward = (msg: RelayMessage) => {
    try {
      // Rejections happen while the service worker restarts; throws after an extension reload.
      void Promise.resolve(send(msg)).catch(() => {});
    } catch {
      /* extension context invalidated */
    }
  };

  const onMessage = (event: MessageEvent) => {
    if (event.source !== win || event.origin !== win.location.origin) return;
    const data: unknown = event.data;
    if (!isBridgeMessage(data)) return;
    forward(data.type === "snapshot" ? { kind: "snapshot", snapshot: data.snapshot } : { kind: "no-editor" });
  };

  win.addEventListener("message", onMessage);
  return () => {
    win.removeEventListener("message", onMessage);
    release();
  };
}

if (typeof chrome !== "undefined" && chrome.runtime?.id) {
  startRelay(window, (m) => chrome.runtime.sendMessage(m));
}
