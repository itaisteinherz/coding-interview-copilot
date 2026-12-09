import {noop} from './noop.js';

export type Queue = <T>(fn: () => Promise<T>) => Promise<T>;
export type WebLocksLike = {request(name: string, cb: () => Promise<unknown>): Promise<unknown>};

/**
Serializes async tasks in a promise chain, continuing after failures. When `lockName` and a Web Locks
implementation are given, also acquires that cross-context lock so separate extension pages never interleave.
*/
export function createQueue(
    lockName?: string,
    locks: WebLocksLike | undefined = lockName === undefined ? undefined : globalThis.navigator?.locks,
): Queue {
    let tail: Promise<unknown> = Promise.resolve();
    return async <T>(fn: () => Promise<T>): Promise<T> => {
        const run = lockName !== undefined && locks !== undefined
            ? async () => locks.request(lockName, fn) as Promise<T>
            : fn;
        const next = tail.catch(noop).then(run);
        tail = next;
        return next;
    };
}
