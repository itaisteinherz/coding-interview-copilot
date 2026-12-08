import type {PanelState, PanelToWorker, WorkerToPanel} from '../shared/types.js';

export type PortLike = {
    postMessage(m: PanelToWorker): void;
    disconnect(): void;
    onMessage: {addListener(f: (m: WorkerToPanel) => void): void};
    onDisconnect: {addListener(f: () => void): void};
};

export type ConnectionDeps = {
    queryActiveTab: () => Promise<number | undefined>;
    connectPort: () => PortLike;
    onState: (s: PanelState) => void;
    onNoTab: () => void;
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (id: unknown) => void;
    setInterval: (fn: () => void, ms: number) => unknown;
    clearInterval: (id: unknown) => void;
};

/**
Optional `?tab=<id>` pins the panel to one tab (used for tab-specific side panels and when opened as a plain page).
*/
export function pinnedTabId(search: string): number | undefined {
    const raw = new URLSearchParams(search).get('tab');
    return raw !== null && /^[1-9]\d*$/u.test(raw) ? Number(raw) : undefined;
}

/**
True when opened inside Chrome's tab-specific side panel (`?tab=<id>&panel=1`), which disconnects while hidden.
*/
export function isTabPanelMode(search: string): boolean {
    return new URLSearchParams(search).get('panel') === '1';
}

const PROBLEM_DEBOUNCE_MS = 500;
const RECONNECT_MS = 500;
/**
Traffic on an open port resets the MV3 service worker idle timer (30 s); ping well inside it.
*/
const PING_MS = 20_000;

/**
Owns the single live port to the worker for the active tab.
*/
export class PanelConnection {
    private port: PortLike | null = null;
    private gen = 0;
    private reconnectTimer: unknown;
    private problemTimer: unknown;
    private pingTimer: unknown;
    private pendingProblem: string | null = null;

    constructor(private readonly deps: ConnectionDeps) {}

    private stopPing(): void {
        this.deps.clearInterval(this.pingTimer);
        this.pingTimer = undefined;
    }

    flushProblem(): void {
        this.deps.clearTimeout(this.problemTimer);
        if (this.pendingProblem === null) {
            return;
        }

        const text = this.pendingProblem;
        this.pendingProblem = null;
        this.send({kind: 'set-problem', text});
    }

    /**
    Drops any debounced set-problem (e.g. a question pack was picked and replaces the text).
    */
    cancelProblem(): void {
        this.deps.clearTimeout(this.problemTimer);
        this.pendingProblem = null;
    }

    /**
  True when the message was handed to a live port; false while disconnected (it is dropped, not queued).
  */
    send(m: PanelToWorker): boolean {
        if (!this.port) {
            return false;
        }

        try {
            this.port.postMessage(m);
            return true;
        } catch {
            return false; // Port is gone; the reconnect logic will re-subscribe
        }
    }

    /**
  Debounced: sent 500 ms after the last call, always to the port that is current when called.
  */
    setProblem(text: string): void {
        this.deps.clearTimeout(this.problemTimer);
        this.pendingProblem = text;
        this.problemTimer = this.deps.setTimeout(() => {
            this.flushProblem();
        }, PROBLEM_DEBOUNCE_MS);
    }

    /**
    Drops the active port and cancels any pending reconnect or in-flight tab query (e.g. when the side panel is hidden).
    */
    disconnect(): void {
        this.gen++;
        this.deps.clearTimeout(this.reconnectTimer);
        this.flushProblem();
        this.stopPing();
        const old = this.port;
        this.port = null;
        old?.disconnect();
    }

    async connect(): Promise<void> {
        this.deps.clearTimeout(this.reconnectTimer);
        this.flushProblem(); // Deliver to the old tab's port before leaving it
        this.stopPing();
        const old = this.port;
        this.port = null;
        old?.disconnect();
        const gen = ++this.gen;
        const tabId = await this.deps.queryActiveTab();
        if (gen !== this.gen) {
            return;
        } // Superseded by a newer connect(); it owns the port

        if (tabId === undefined) {
            this.deps.onNoTab();
            return;
        }

        const p = this.deps.connectPort();
        this.port = p;
        p.onMessage.addListener(m => {
            if (this.port === p && m.kind === 'state') {
                this.deps.onState(m.state);
            }
        });
        p.onDisconnect.addListener(() => {
            if (this.port !== p) {
                return;
            }

            this.port = null;
            this.stopPing();
            this.reconnectTimer = this.deps.setTimeout(() => {
                void this.connect();
            }, RECONNECT_MS); // Worker restarted
        });
        p.postMessage({kind: 'subscribe', tabId});
        this.pingTimer = this.deps.setInterval(() => {
            this.send({kind: 'ping'});
        }, PING_MS);
    }
}
