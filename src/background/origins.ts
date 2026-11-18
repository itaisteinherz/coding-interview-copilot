// Self-hosted Rustpad support: user-added origins get the same bridge/relay content scripts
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
const idFor = (prefix: string, pattern: string) => `${prefix}-${pattern.replaceAll(/[^0-9a-z]/gi, '_')}`;

/**
Makes the registered content scripts match exactly the granted custom origins.
*/
export async function syncContentScripts(origins: string[], c: ChromeLike): Promise<void> {
    const patterns = new Set<string>();
    for (const o of origins) {
        const p = toMatchPattern(o);
        // eslint-disable-next-line no-await-in-loop -- sequential on purpose: one permission check at a time, in order
        if (p !== null && p !== '' && !isBuiltinPattern(p) && (await c.permissions.contains({origins: [p]}))) {
            patterns.add(p);
        }
    }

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
}
