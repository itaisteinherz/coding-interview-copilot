import type {PortLike} from '../../src/background/service-worker.js';
import type {StorageLike} from '../../src/history/storage.js';
import type {Jump} from '../../src/sidepanel/ui.js';
import type {Pack} from '../../src/shared/pack.js';
import type {
    PanelState,
    PanelToWorker,
    Review,
    Snapshot,
    WorkerToPanel,
} from '../../src/shared/types.js';

/**
Drains pending microtask chains deterministically without real wall-clock waits.
*/
export async function flush(turns = 20): Promise<void> {
    for (let i = 0; i < turns; i++) {
        // eslint-disable-next-line no-await-in-loop -- step through chained async continuations
        await Promise.resolve();
    }
}

/**
In-memory chrome.storage.local: values are structured-cloned like the real one, and every call yields via microtask.
*/
export function fakeStorage() {
    const data = new Map<string, unknown>();
    const writes: string[][] = [];
    const storage: StorageLike = {
        async get(keys) {
            await Promise.resolve();
            const out: Record<string, unknown> = {};
            for (const k of typeof keys === 'string' ? [keys] : keys) {
                if (data.has(k)) {
                    out[k] = structuredClone(data.get(k));
                }
            }

            return out;
        },
        async set(items) {
            await Promise.resolve();
            writes.push(Object.keys(items));
            for (const [k, v] of Object.entries(items)) {
                data.set(k, structuredClone(v));
            }
        },
        async remove(keys) {
            await Promise.resolve();
            for (const k of typeof keys === 'string' ? [keys] : keys) {
                data.delete(k);
            }
        },
    };
    return {storage, data, writes};
}

export function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
    return {
        code: 'x = 1',
        language: 'python',
        versionId: 1,
        capturedAt: 0,
        ...overrides,
    };
}

export function makeReview(overrides: Partial<Review> = {}): Review {
    return {
        score: 4.5,
        scale: {min: 1, max: 6},
        summary: {
            overall: 'Works.',
            strengths: 'Clear names.',
            weaknesses: 'No tests.',
            complexity: 'O(n) time.',
        },
        issues: [{
            line: 2, endLine: 3, severity: 'warning', category: 'bug', message: 'Off by one.',
        }],
        questions: [{question: 'Why a dict?', why: 'Checks trade-offs.', lines: [1]}],
        reviewedCode: 'x = 1',
        reviewedVersionId: 1,
        reviewedAt: 0,
        servedBy: 'mock-model',
        usage: {
            input: 100, cached: 0, output: 50, reasoning: 10,
        },
        ...overrides,
    };
}

export function makePanelState(overrides: Partial<PanelState> = {}): PanelState {
    return {
        status: 'ready',
        snapshot: null,
        review: null,
        error: null,
        stale: false,
        problem: '',
        progress: null,
        totalUsage: null,
        timeline: [],
        changes: null,
        asked: [],
        padUrl: null,
        pack: null,
        clockStartedAt: null,
        ...overrides,
    };
}

export function makePack(overrides: Partial<Pack> = {}): Pack {
    return {
        id: 'p1',
        title: 'Top k',
        problem: 'Return the k most frequent.',
        reference: 'heap',
        pitfalls: [],
        hints: ['Count first'],
        scoring: '',
        questions: ['Why a heap?'],
        ...overrides,
    };
}

export function fakePort(options: {throwAfterDisconnect?: boolean} = {}) {
    let onMessage: (m: PanelToWorker) => void = () => {};
    let onDisconnect: () => void = () => {};
    let isDisconnected = false;
    const sent: WorkerToPanel[] = [];
    const port: PortLike = {
        postMessage(m) {
            if (isDisconnected && options.throwAfterDisconnect) {
                throw new Error('Attempting to use a disconnected port object');
            }

            sent.push(m);
        },
        onMessage: {
            addListener(cb) {
                onMessage = cb;
            },
        },
        onDisconnect: {
            addListener(cb) {
                onDisconnect = cb;
            },
        },
    };
    return {
        port,
        sent,
        send(m: PanelToWorker) {
            onMessage(m);
        },
        disconnect() {
            isDisconnected = true;
            onDisconnect();
        },
    };
}

export function trackJump() {
    const calls: unknown[] = [];
    const jump: Jump = {
        onReveal(start, end) {
            calls.push(['reveal', start, end]);
        },
        onHover(source, lines) {
            calls.push(['hover', source, lines]);
        },
    };
    return {calls, jump};
}

export const snap = (code: string, versionId: number, capturedAt: number, language = 'python'): Snapshot =>
    makeSnapshot({
        code, language, versionId, capturedAt,
    });

export const review = (code: string, versionId: number, reviewedAt: number, extra: Partial<Review> = {}): Review =>
    makeReview({
        reviewedCode: code, reviewedVersionId: versionId, reviewedAt, ...extra,
    });
