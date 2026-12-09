import {AUTO_MAX_WAIT_MS, AUTO_SETTLE_MS, AUTO_SPACING_MS} from '../settings.js';

export type AutoSchedulerDeps = {
    now: () => number;
    setTimeout: (cb: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
    isOwed: (tabId: number) => boolean;
    isAnalyzing: (tabId: number) => boolean;
    onTrigger: (tabId: number) => void;
};

/**
Per-tab auto-analyze debounce, spacing, max-wait cap, and failure backoff.
*/
export class AutoScheduler {
    private readonly timers = new Map<number, unknown>();
    private readonly lastStart = new Map<number, number>();
    private readonly lastChange = new Map<number, number>();
    private readonly pendingSince = new Map<number, number>();
    private readonly failedCode = new Map<number, string>();

    constructor(private readonly deps: AutoSchedulerDeps) {}

    cancel(tabId: number): void {
        if (this.timers.has(tabId)) {
            this.deps.clearTimeout(this.timers.get(tabId));
        }

        this.timers.delete(tabId);
    }

    isBackedOff(tabId: number, code: string): boolean {
        return this.failedCode.get(tabId) === code;
    }

    noteChange(tabId: number): void {
        const at = this.deps.now();
        this.lastChange.set(tabId, at);
        if (!this.pendingSince.has(tabId)) {
            this.pendingSince.set(tabId, at);
        }
    }

    noteStart(tabId: number): void {
        this.lastStart.set(tabId, this.deps.now());
        this.pendingSince.delete(tabId); // Changes from here on wait for the next start
    }

    noteResult(tabId: number, code: string, isError: boolean): void {
        if (isError) {
            this.failedCode.set(tabId, code); // Back off: no automatic retry until the code changes
        } else {
            this.failedCode.delete(tabId);
        }
    }

    clearFailed(tabId: number): void {
        this.failedCode.delete(tabId);
    }

    resetForPad(tabId: number): void {
        this.cancel(tabId);
        this.failedCode.delete(tabId);
        this.lastChange.delete(tabId);
        this.pendingSince.delete(tabId);
    }

    clearTab(tabId: number): void {
        this.resetForPad(tabId);
        this.lastStart.delete(tabId);
    }

    /**
    Starts an automatic review when one is owed and due: the code has been unchanged for AUTO_SETTLE_MS (or a change
    has waited AUTO_MAX_WAIT_MS), and AUTO_SPACING_MS have passed since the last start. Otherwise schedules itself for
    that moment; each change reschedules it. A running review is never joined by a second one (its completion calls
    this again), and the start always takes the latest snapshot.
    */
    consider(tabId: number): void {
        if (!this.deps.isOwed(tabId)) {
            this.cancel(tabId);
            return;
        }

        if (this.deps.isAnalyzing(tabId)) {
            return;
        }

        const settledAt = Math.min(
            (this.lastChange.get(tabId) ?? -Infinity) + AUTO_SETTLE_MS,
            (this.pendingSince.get(tabId) ?? -Infinity) + AUTO_MAX_WAIT_MS,
        );
        const wait = Math.max((this.lastStart.get(tabId) ?? -Infinity) + AUTO_SPACING_MS, settledAt) - this.deps.now();
        this.cancel(tabId);
        if (wait <= 0) {
            this.deps.onTrigger(tabId);
            return;
        }

        this.timers.set(tabId, this.deps.setTimeout(() => {
            this.timers.delete(tabId);
            this.consider(tabId);
        }, wait));
    }
}
