import type {BridgeMessage, RelayRequest} from '../shared/types.js';
import {claimOnce} from '../shared/once.js';
import {noop} from '../shared/noop.js';
import {
    findActiveModel,
    type Disposable,
    type EditorLike,
    type ModelLike,
    type MonacoLike,
} from './find-model.js';

const POLL_MS = 1000;
const POLL_LIMIT_MS = 30_000;

/**
 Read-only bridge (MAIN world). Observes Monaco via getters and listeners and
 posts snapshots to the content script. Returns a function that stops it.
 */
export function startBridge(
    win: Window & {monaco?: MonacoLike},
    options: {debounceMs?: number} = {},
): () => void {
    const release = claimOnce(win, '__codingInterviewCopilotBridge');
    if (!release) {
        return noop;
    }

    const debounceMs = options.debounceMs ?? 750;
    const {origin} = win.location;
    let isStopped = false;
    let monaco: MonacoLike | null = null;
    let model: ModelLike | null = null;
    let modelSubs: Disposable[] = [];
    let modelCreatedSub: Disposable | null = null;
    const editorSubs = new Map<EditorLike, Disposable>();
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let reattachTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let hasGivenUp = false;

    const post = (message: BridgeMessage) => {
        win.postMessage(message, origin);
    };

    const postSnapshot = () => {
        if (!model || model.isDisposed()) {
            return;
        }

        post({
            source: 'coding-interview-copilot-bridge',
            type: 'snapshot',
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
        // OnDidCreateModel fires before editor.setModel, and onWillDispose before the
        // disposed flag is set; look again next tick (fallback to onDidChangeModel).
        reattachTimer = setTimeout(attach, 0);
    };

    const clearModelSubs = () => {
        for (const s of modelSubs) {
            s.dispose();
        }

        modelSubs = [];
    };

    function watchEditors(m: MonacoLike): void {
        for (const ed of m.editor.getEditors()) {
            if (!editorSubs.has(ed)) {
                editorSubs.set(ed, ed.onDidChangeModel(attach));
            }
        }
    }

    function attach(): void {
        if (isStopped || !monaco) {
            return;
        }

        watchEditors(monaco);
        const next = findActiveModel(monaco);
        if (next === model && (!next?.isDisposed())) {
            return;
        }

        clearModelSubs();
        clearTimeout(debounceTimer);
        model = next;
        if (!next) {
            return;
        }

        modelSubs = [
            next.onDidChangeContent(schedulePost),
            next.onDidChangeLanguage(schedulePost),
            next.onWillDispose(scheduleReattach),
        ];
        clearInterval(pollTimer);
        postSnapshot();
    }

    const connect = (m: MonacoLike) => {
        monaco = m;
        modelCreatedSub = m.editor.onDidCreateModel(scheduleReattach);
        attach();
    };

    // A relay injected after this bridge started (extension installed/updated with the pad open)
    // asks for the current state. Read-only: it only re-posts what the bridge already reports.
    const onMessage = (event: MessageEvent) => {
        const data = event.data as Partial<RelayRequest> | null;
        if (event.source !== win || event.origin !== origin || data?.source !== 'coding-interview-copilot-relay' || data.type !== 'resync') {
            return;
        }

        if (model && !model.isDisposed()) {
            postSnapshot();
        } else if (hasGivenUp) {
            post({source: 'coding-interview-copilot-bridge', type: 'no-editor'});
        }
    };

    win.addEventListener('message', onMessage);

    const stop = () => {
        isStopped = true;
        win.removeEventListener('message', onMessage);
        clearModelSubs();
        modelCreatedSub?.dispose();
        editorSubs.forEach(s => {
            s.dispose();
        });
        editorSubs.clear();
        modelCreatedSub = null;
        clearTimeout(debounceTimer);
        clearTimeout(reattachTimer);
        clearInterval(pollTimer);
        release();
    };

    if (win.monaco) {
        connect(win.monaco);
    }

    if (model === null) {
        let waited = 0;
        pollTimer = setInterval(() => {
            waited += POLL_MS;
            if (!monaco && win.monaco) {
                connect(win.monaco);
            } else if (monaco) {
                attach();
            }

            if (model !== null || waited < POLL_LIMIT_MS) {
                return;
            }

            clearInterval(pollTimer);
            hasGivenUp = true;
            post({source: 'coding-interview-copilot-bridge', type: 'no-editor'});
        }, POLL_MS);
    }

    return stop;
}

// eslint-disable-next-line unicorn/no-optional-chaining-on-undeclared-variable -- the typeof check guards the bare `chrome` reference
if (typeof chrome === 'undefined' || (chrome.runtime?.id ?? '') === '') {
    startBridge(window);
}
