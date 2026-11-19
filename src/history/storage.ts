import {noop} from '../shared/noop.js';
import {metaOf} from './session.js';
import type {HistoryIndex, Session} from './types.js';

/**
The part of chrome.storage.local the history uses. History is kept only here, in this browser.
*/
export type StorageLike = {
    get(keys: string | string[]): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove(keys: string | string[]): Promise<void>;
};

/**
Every history key in chrome.storage.local starts with this.
*/
export const HISTORY_KEY_PREFIX = 'history:';
export const INDEX_KEY = 'history:index';
export const PRUNED_KEY = 'history:prunedAt';
export const SESSION_PREFIX = 'history:session:';
export const sessionKey = (id: string) => `${SESSION_PREFIX}${id}`;

export type Lock = <T>(fn: () => Promise<T>) => Promise<T>;

/**
Serializes history writes. Inside one context a promise chain; across contexts (the worker and the
History page share the extension origin) also a Web Lock, so a delete on the page and a snapshot in
the worker never interleave their read-modify-write of the index.
*/
export function createLock(locks: {request(name: string, cb: () => Promise<unknown>): Promise<unknown>} | undefined = globalThis.navigator?.locks): Lock {
    let tail: Promise<unknown> = Promise.resolve();
    return async <T>(fn: () => Promise<T>): Promise<T> => {
        const run = locks === undefined ? fn : async () => locks.request('coding-interview-copilot-history', fn) as Promise<T>;
        // Run after the previous task whether it failed or not.
        const next = tail.catch(noop).then(run);
        tail = next;
        return next;
    };
}

export async function loadIndex(storage: StorageLike): Promise<HistoryIndex> {
    const got = await storage.get(INDEX_KEY);
    const index: unknown = got[INDEX_KEY];
    return typeof index === 'object' && index !== null ? {...(index as HistoryIndex)} : {};
}

export async function loadSession(storage: StorageLike, id: string): Promise<Session | undefined> {
    const got = await storage.get(sessionKey(id));
    return got[sessionKey(id)] as Session | undefined;
}

/**
One write: the session's own key plus its row in the index. Other sessions are not rewritten.
*/
export async function saveSession(storage: StorageLike, session: Session, index: HistoryIndex): Promise<void> {
    await storage.set({[sessionKey(session.id)]: session, [INDEX_KEY]: {...index, [session.id]: metaOf(session)}});
}

export async function deleteSessions(storage: StorageLike, ids: string[]): Promise<void> {
    if (ids.length === 0) {
        return;
    }

    const index = await loadIndex(storage);
    for (const id of ids) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- the index is a plain id-keyed record
        delete index[id];
    }

    await storage.remove(ids.map(id => sessionKey(id)));
    await storage.set({[INDEX_KEY]: index});
}

export async function deleteAllSessions(storage: StorageLike): Promise<void> {
    const index = await loadIndex(storage);
    await storage.remove([...Object.keys(index).map(id => sessionKey(id)), INDEX_KEY]);
}
