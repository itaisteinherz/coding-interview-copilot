import type {RelayMessage, RelayRequest} from '../shared/types.js';
import {claimOnce} from '../shared/once.js';
import {noop} from '../shared/noop.js';
import {isBridgeMessage} from './validate.js';

/**
 Content-script relay (isolated world). Forwards validated bridge messages to
 the extension. Returns a function that stops it.
 */
export function startRelay(win: Window, send: (message: RelayMessage) => Promise<unknown> | void): () => void {
    const release = claimOnce(win, '__codingInterviewCopilotRelay');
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

    win.addEventListener('message', onMessage);
    // If the bridge started before this relay (pad already open when the extension was installed
    // or updated), its first snapshot was missed: ask for the current state.
    const resync: RelayRequest = {source: 'coding-interview-copilot-relay', type: 'resync'};
    win.postMessage(resync, win.location.origin);
    return () => {
        win.removeEventListener('message', onMessage);
        release();
    };
}

// eslint-disable-next-line unicorn/no-optional-chaining-on-undeclared-variable -- the typeof check guards the bare `chrome` reference
if (typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id)) {
    startRelay(window, m => chrome.runtime.sendMessage(m));
}
