import type {Review, Snapshot} from '../shared/types.js';
import {
    addReview,
    addSnapshot,
    DEFAULT_CAPS,
    expiredSessions,
    newSession,
    pickSession,
    PRUNE_EVERY_MS,
    type Caps,
} from '../history/session.js';
import {
    createLock,
    deleteSessions,
    INDEX_KEY,
    loadIndex,
    loadSession,
    parseIndex,
    PRUNED_KEY,
    saveSession,
    type Lock,
    type StorageLike,
} from '../history/storage.js';
import type {HistoryIndex, Session} from '../history/types.js';

type HistoryDeps = {
    storage: StorageLike;
    /**
    The "Record code history" setting; read on every event so turning it off stops recording at once.
    */
    isEnabled: () => Promise<boolean>;
    now?: () => number;
    lock?: Lock;
    /**
    Fallback when the worker restarted and has not seen a snapshot from this tab yet.
    */
    padUrlOf?: (tabId: number) => Promise<string | undefined>;
    newId?: () => string;
    caps?: Caps;
};

export type HistoryRecorder = ReturnType<typeof createHistoryRecorder>;

/**
Records each pad's code snapshots and reviews into per-session keys in local storage.
*/
export function createHistoryRecorder(deps: HistoryDeps) {
    const {storage} = deps;
    const now = deps.now ?? Date.now;
    const lock = deps.lock ?? createLock();
    const caps = deps.caps ?? DEFAULT_CAPS;
    const newId = deps.newId ?? (() => `${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
    const padUrls = new Map<number, string>();

    async function padUrlFor(tabId: number): Promise<string | undefined> {
        return padUrls.get(tabId) ?? deps.padUrlOf?.(tabId).catch(() => undefined);
    }

    async function pruneLocked(index: HistoryIndex, at: number): Promise<HistoryIndex> {
        const expired = expiredSessions(index, at);
        const nextIndex = expired.length > 0 ? await deleteSessions(storage, expired, index) : index;
        await storage.set({[PRUNED_KEY]: at});
        return nextIndex;
    }

    async function record(tabId: number, given: string | undefined, hasChanged: (s: Session, at: number) => boolean, isNew = false): Promise<void> {
        if (given !== undefined && given !== '') {
            padUrls.set(tabId, given); // Even while off, so turning it on records this tab at once
        }

        if (!(await deps.isEnabled())) {
            return;
        }

        const padUrl = await padUrlFor(tabId);
        if (padUrl === undefined || padUrl === '') {
            return;
        }

        await lock(async () => {
            const at = now();
            const got = await storage.get([INDEX_KEY, PRUNED_KEY]);
            let index = parseIndex(got[INDEX_KEY]);
            const pruned = got[PRUNED_KEY];
            if (typeof pruned !== 'number' || at - pruned >= PRUNE_EVERY_MS) {
                index = await pruneLocked(index, at);
            }

            const id = isNew ? undefined : pickSession(index, padUrl, at);
            const session = (id === undefined ? undefined : await loadSession(storage, id)) ?? newSession(newId(), padUrl, at);
            if (hasChanged(session, at)) {
                await saveSession(storage, session, index);
            }
        });
    }

    return {
        snapshot(tabId: number, snap: Snapshot, context: {padUrl?: string; problem?: string} = {}): Promise<void> {
            return record(tabId, context.padUrl, (s, at) => addSnapshot(s, snap, {now: at, problem: context.problem, caps}));
        },
        /**
        Opens a new session for the pad with `snap` as its first snapshot (another question was picked); later
        snapshots and reviews go to it, as the pad's most recent session.
        */
        startSession(tabId: number, snap: Snapshot, context: {padUrl?: string; problem?: string} = {}): Promise<void> {
            return record(tabId, context.padUrl, (s, at) => addSnapshot(s, snap, {now: at, problem: context.problem, caps}), true);
        },
        review(tabId: number, review: Review, snap: Snapshot, problem?: string): Promise<void> {
            return record(tabId, undefined, (s, at) => addReview(s, review, snap, {now: at, problem, caps}));
        },
        /**
        Deletes sessions idle for more than 30 days (run on worker startup).
        */
        prune(): Promise<void> {
            return lock(async () => {
                await pruneLocked(await loadIndex(storage), now());
            });
        },
        forgetTab(tabId: number): void {
            padUrls.delete(tabId);
        },
    };
}
