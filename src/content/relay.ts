import type {BridgeMessage, RelayMessage, RelayRequest} from '../shared/types.js';
import {BUILD_ID, claimOnce} from '../shared/once.js';
import {noop} from '../shared/noop.js';
import {isLineRange, sanitizeHighlightItems} from '../shared/highlights.js';

const RELAY_SOURCE = 'coding-interview-copilot-relay';

/**
Runtime check for messages posted by the MAIN-world bridge (untrusted page input).
*/
export function isBridgeMessage(x: unknown): x is BridgeMessage {
    if (typeof x !== 'object' || x === null) {
        return false;
    }

    const m = x as Record<string, unknown>;
    if (m.source !== 'coding-interview-copilot-bridge') {
        return false;
    }

    if (m.type === 'no-editor') {
        return true;
    }

    if (m.type !== 'snapshot') {
        return false;
    }

    const s = m.snapshot as Record<string, unknown> | null | undefined;
    return (
        typeof s === 'object'
        && s !== null
        && typeof s.code === 'string'
        && typeof s.language === 'string'
        && typeof s.versionId === 'number'
        && Number.isFinite(s.versionId)
        && typeof s.capturedAt === 'number'
        && Number.isFinite(s.capturedAt)
    );
}

/**
Validates a worker-to-tab message and rebuilds it into a sanitized `RelayRequest` in one pass, or returns null.
*/
export function parseWorkerToTab(x: unknown): RelayRequest | null {
    if (typeof x !== 'object' || x === null) {
        return null;
    }

    const m = x as Record<string, unknown>;
    const {reviewedAt} = m;
    if (typeof reviewedAt !== 'number' || !Number.isFinite(reviewedAt)) {
        return null;
    }

    if (m.kind === 'reveal') {
        return isLineRange(m)
            ? {
                source: RELAY_SOURCE, type: 'reveal', reviewedAt, start: m.start, end: m.end,
            }
            : null;
    }

    if (m.kind === 'hover') {
        if (m.start === null) {
            return {
                source: RELAY_SOURCE, type: 'hover', reviewedAt, start: null,
            };
        }

        return isLineRange(m)
            ? {
                source: RELAY_SOURCE, type: 'hover', reviewedAt, start: m.start, end: m.end,
            }
            : null;
    }

    if (m.kind === 'highlights' && typeof m.reviewedCode === 'string') {
        const items = sanitizeHighlightItems(m.items);
        return items
            ? {
                source: RELAY_SOURCE, type: 'highlights', reviewedCode: m.reviewedCode, reviewedAt, items,
            }
            : null;
    }

    return null;
}

/**
 Content-script relay (isolated world). Forwards validated bridge messages to
 the extension. Returns a function that stops it.
 */
export function startRelay(
    win: Window,
    send: (message: RelayMessage) => Promise<unknown> | void,
    onWorkerMessage?: (listener: (message: unknown) => void) => () => void,
): () => void {
    // Called by a newer build taking over the page; `stop` is defined below, long before that can happen.
    const release = claimOnce(win, '__codingInterviewCopilotRelay', BUILD_ID, () => {
        stop();
    });
    if (!release) {
        return noop;
    }

    const forward = (message: RelayMessage) => {
        try {
            // Rejections happen while the service worker restarts; throws after an extension reload.
            void Promise.resolve(send(message)).catch(noop);
        } catch {
            /*
      Extension context invalidated
      */
        }
    };

    const onMessage = (event: MessageEvent) => {
        if (event.source !== win || event.origin !== win.location.origin) {
            return;
        }

        const data = event.data as unknown;
        if (!isBridgeMessage(data)) {
            return;
        }

        if (data.type === 'no-editor') {
            forward({kind: 'no-editor'});
            return;
        }

        // Rebuilt from validated fields only: never forward the page-supplied object itself.
        const {code, language, versionId, capturedAt} = data.snapshot;
        forward({
            kind: 'snapshot', snapshot: {
                code, language, versionId, capturedAt,
            },
        });
    };

    const toPage = (message: unknown) => {
        const request = parseWorkerToTab(message);
        if (request) {
            win.postMessage(request, win.location.origin);
        }
    };

    const sendResync = () => {
        const resync: RelayRequest = {source: RELAY_SOURCE, type: 'resync'};
        win.postMessage(resync, win.location.origin);
    };

    win.addEventListener('message', onMessage);
    // Switching pads via hash (#a -> #b) in the same tab keeps the same page alive; ask the bridge for a fresh
    // snapshot so the worker sees the new tab URL even when both pads have the same (e.g. empty) text.
    win.addEventListener('hashchange', sendResync);
    const unsubscribe = onWorkerMessage?.(toPage);
    forward({kind: 'hello'});
    // If the bridge started before this relay (pad already open when the extension was installed
    // or updated), its first snapshot was missed: ask for the current state.
    sendResync();
    const stop = () => {
        win.removeEventListener('message', onMessage);
        win.removeEventListener('hashchange', sendResync);
        release();
        unsubscribe?.(); // Last: throws once this instance's extension context is gone
    };

    return stop;
}

// eslint-disable-next-line unicorn/no-optional-chaining-on-undeclared-variable -- the typeof check guards the bare `chrome` reference
if (typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id)) {
    startRelay(window, async m => chrome.runtime.sendMessage(m), listener => {
        const cb = (message: unknown) => {
            listener(message);
        };

        chrome.runtime.onMessage.addListener(cb);
        return () => {
            chrome.runtime.onMessage.removeListener(cb);
        };
    });
}
