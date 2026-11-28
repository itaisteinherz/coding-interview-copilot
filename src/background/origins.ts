import {noop} from '../shared/noop.js';

// Other pad sites: user-added origins get the same bridge/relay content scripts
// that the manifest declares for rustpad.io, registered dynamically.

/**
Match patterns the manifest's content_scripts already cover; keep in sync with static/manifest.json (tested).
*/
export const BUILTIN_MATCHES: readonly string[] = ['https://rustpad.io/*'];
export const isBuiltinPattern = (p: string) => BUILTIN_MATCHES.includes(p);

/**
"https://pad.acme.dev/x" -> "https://pad.acme.dev/*". Null for invalid, non-http(s) or wildcard hosts.
*/
export function toMatchPattern(input: string): string | null {
    let u: URL;
    try {
        u = new URL(input.trim());
    } catch {
        return null;
    }

    return (u.protocol !== 'https:' && u.protocol !== 'http:') || u.hostname === '' || u.hostname.includes('*') ? null : `${u.protocol}//${u.host}/*`;
}

/**
True when `url` is on a built-in pad site or one of the configured custom origins.
*/
export function isPadUrl(url: string, customOrigins: string[]): boolean {
    const pattern = toMatchPattern(url);
    return pattern !== null && (isBuiltinPattern(pattern) || customOrigins.some(o => toMatchPattern(o) === pattern));
}

type ScriptingLike = {
    getRegisteredContentScripts(): Promise<Array<{id: string}>>;
    registerContentScripts(s: unknown[]): Promise<void>;
    unregisterContentScripts(f: {ids: string[]}): Promise<void>;
};
export type ChromeLike = {
    scripting: ScriptingLike;
    permissions: {contains(p: {origins: string[]}): Promise<boolean>};
};

// eslint-disable-next-line require-unicode-regexp -- with `v`, astral chars become one `_` (not two) and `/i` folds U+212A into `k`
const idFor = (prefix: string, pattern: string) => `${prefix}-${pattern.replaceAll(/[^0-9a-z]/gi, c => `_${(c.codePointAt(0) ?? 0).toString(16)}`)}`;

async function grantedPatterns(origins: string[], c: Pick<ChromeLike, 'permissions'>): Promise<Set<string>> {
    const patterns = new Set<string>();
    for (const o of origins) {
        const p = toMatchPattern(o);
        // eslint-disable-next-line no-await-in-loop -- sequential on purpose: one permission check at a time, in order
        if (p !== null && p !== '' && !isBuiltinPattern(p) && (await c.permissions.contains({origins: [p]}))) {
            patterns.add(p);
        }
    }

    return patterns;
}

export type InjectorLike = Pick<ChromeLike, 'permissions'> & {
    tabs: {query(q: {url: string[]}): Promise<Array<{id?: number}>>};
    scripting: {executeScript(i: {target: {tabId: number}; files: string[]; world?: 'MAIN'}): Promise<unknown>};
};

/**
Ids of open tabs on rustpad.io or a granted custom origin, i.e. tabs that may run the relay.
*/
export async function openPadTabIds(origins: string[], c: Pick<InjectorLike, 'permissions' | 'tabs'>): Promise<number[]> {
    const url = [...BUILTIN_MATCHES, ...await grantedPatterns(origins, c)];
    const tabs = await c.tabs.query({url});
    return tabs.flatMap(({id}) => (id === undefined ? [] : [id]));
}

/**
 Chrome only injects manifest/registered content scripts into pages loaded after install or update,
 so pads that were already open would stay invisible until reloaded. Inject into them now: the
 MAIN-world bridge first (it replaces one an update left running), then the relay, whose hello and
 resync then reach the new bridge (highlights re-sent, current code re-posted). Both are once-guarded.
 */
export async function injectIntoOpenTabs(origins: string[], c: InjectorLike): Promise<void> {
    for (const id of await openPadTabIds(origins, c)) {
        try {
            // eslint-disable-next-line no-await-in-loop -- the bridge must be in place before the relay's hello
            await c.scripting.executeScript({target: {tabId: id}, files: ['src/page/bridge.js'], world: 'MAIN'});
            // eslint-disable-next-line no-await-in-loop -- same tab, after the bridge
            await c.scripting.executeScript({target: {tabId: id}, files: ['src/content/relay.js']});
        } catch {
            // Discarded, crashed or error-page tabs can't be scripted; they get the scripts on next load.
        }
    }
}

// Serializes concurrent syncs (install, settings change, permission removal) so they never register duplicate ids.
let syncQueue: Promise<void> = Promise.resolve();

/**
Makes the registered content scripts match exactly the granted custom origins.
*/
export async function syncContentScripts(origins: string[], c: ChromeLike): Promise<void> {
    const run = syncQueue.then(async () => {
        const patterns = await grantedPatterns(origins, c);
        const wanted = new Map<string, unknown>();
        for (const p of patterns) {
            wanted.set(idFor('bridge', p), {
                id: idFor('bridge', p), matches: [p], js: ['src/page/bridge.js'], world: 'MAIN', runAt: 'document_idle',
            });
            wanted.set(idFor('relay', p), {
                id: idFor('relay', p), matches: [p], js: ['src/content/relay.js'], runAt: 'document_idle',
            });
        }

        const registered = await c.scripting.getRegisteredContentScripts();
        const existing = registered.map(s => s.id);
        // Only touch our own ids; never unregister anything we did not register.
        const stale = existing.filter(id => /^(?:bridge|relay)-/u.test(id) && !wanted.has(id));
        if (stale.length > 0) {
            await c.scripting.unregisterContentScripts({ids: stale});
        }

        const fresh = [...wanted].filter(([id]) => !existing.includes(id)).map(([, v]) => v);
        if (fresh.length > 0) {
            await c.scripting.registerContentScripts(fresh);
        }
    });
    syncQueue = run.catch(noop);
    return run;
}
