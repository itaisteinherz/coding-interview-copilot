import {createQueue, type Queue, type WebLocksLike} from '../shared/queue.js';
import {parseScale, type ScoreScale} from '../shared/score.js';
import type {ReviewSummary} from '../shared/types.js';
import {metaOf} from './session.js';
import type {
    HistoryIndex,
    HistoryReview,
    Session,
    SessionMeta,
} from './types.js';

/**
The part of chrome.storage.local the history uses. History is kept only here, in this browser.
*/
export type StorageLike = {
    get(keys: string | string[]): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove(keys: string | string[]): Promise<void>;
};

export const INDEX_KEY = 'history:index';
export const PRUNED_KEY = 'history:prunedAt';
export const SESSION_PREFIX = 'history:session:';
export const sessionKey = (id: string) => `${SESSION_PREFIX}${id}`;

export type Lock = Queue;

/**
Serializes history writes. Inside one context a promise chain; across contexts (the worker and the
History page share the extension origin) also a Web Lock, so a delete on the page and a snapshot in
the worker never interleave their read-modify-write of the index.
*/
export function createLock(locks: WebLocksLike | undefined = globalThis.navigator?.locks): Lock {
    return createQueue('coding-interview-copilot-history', locks);
}

function normalizeScale(raw: unknown): ScoreScale | undefined {
    if (typeof raw !== 'object' || raw === null) {
        return undefined;
    }

    const {min, max} = raw as {min?: unknown; max?: unknown};
    if (typeof min !== 'number' || typeof max !== 'number') {
        return undefined;
    }

    const parsed = parseScale(min, max);
    return 'error' in parsed ? undefined : parsed;
}

function normalizeSummary(raw: unknown): ReviewSummary | string {
    if (typeof raw === 'string') {
        return raw;
    }

    if (typeof raw !== 'object' || raw === null) {
        return '';
    }

    const record = raw as Record<string, unknown>;
    const summary: ReviewSummary = {
        overall: typeof record.overall === 'string' ? record.overall : '',
        strengths: typeof record.strengths === 'string' ? record.strengths : '',
        weaknesses: typeof record.weaknesses === 'string' ? record.weaknesses : '',
        complexity: typeof record.complexity === 'string' ? record.complexity : '',
    };
    return summary;
}

function normalizeReview(raw: HistoryReview): HistoryReview {
    const scale = normalizeScale(raw.scale);
    const next: HistoryReview = {
        ...raw,
        summary: normalizeSummary(raw.summary),
        issues: Array.isArray(raw.issues) ? raw.issues : [],
        questions: Array.isArray(raw.questions) ? raw.questions : [],
    };
    if (scale === undefined) {
        delete next.scale;
    } else {
        next.scale = scale;
    }

    return next;
}

function normalizeSession(raw: unknown): Session | undefined {
    if (typeof raw !== 'object' || raw === null) {
        return undefined;
    }

    const s = raw as Session;
    return {
        ...s,
        snapshots: Array.isArray(s.snapshots) ? s.snapshots : [],
        reviews: Array.isArray(s.reviews) ? s.reviews.map(r => normalizeReview(r)) : [],
    };
}

/**
Normalizes a raw index value read from storage (including pre-v0.6.0 rows lacking `lastScale`).
*/
export function parseIndex(raw: unknown): HistoryIndex {
    if (typeof raw !== 'object' || raw === null) {
        return {};
    }

    const out: HistoryIndex = {};
    for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof entry !== 'object' || entry === null) {
            continue;
        }

        const next: SessionMeta = {...(entry as SessionMeta)};
        const lastScale = normalizeScale(next.lastScale);
        if (lastScale === undefined) {
            delete next.lastScale;
        } else {
            next.lastScale = lastScale;
        }

        out[id] = next;
    }

    return out;
}

export async function loadIndex(storage: StorageLike): Promise<HistoryIndex> {
    const got = await storage.get(INDEX_KEY);
    return parseIndex(got[INDEX_KEY]);
}

export async function loadSession(storage: StorageLike, id: string): Promise<Session | undefined> {
    const got = await storage.get(sessionKey(id));
    return normalizeSession(got[sessionKey(id)]);
}

/**
One write: the session's own key plus its row in the index. Other sessions are not rewritten.
*/
export async function saveSession(storage: StorageLike, session: Session, index: HistoryIndex): Promise<void> {
    await storage.set({[sessionKey(session.id)]: session, [INDEX_KEY]: {...index, [session.id]: metaOf(session)}});
}

export async function deleteSessions(storage: StorageLike, ids: string[], existing?: HistoryIndex): Promise<HistoryIndex> {
    const index = existing ? {...existing} : await loadIndex(storage);
    if (ids.length === 0) {
        return index;
    }

    for (const id of ids) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- the index is a plain id-keyed record
        delete index[id];
    }

    await storage.set({[INDEX_KEY]: index});
    await storage.remove(ids.map(id => sessionKey(id)));
    return index;
}

export async function deleteAllSessions(storage: StorageLike): Promise<void> {
    const index = await loadIndex(storage);
    await storage.remove([...Object.keys(index).map(id => sessionKey(id)), INDEX_KEY]);
}
