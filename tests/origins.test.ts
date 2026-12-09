import {readFileSync} from 'node:fs';
import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {
    injectIntoOpenTabs,
    openPadTabIds,
    syncContentScripts,
} from '../src/background/origins.js';
import {
    BUILTIN_MATCHES,
    isBuiltinPattern,
    isPadUrl,
    toMatchPattern,
} from '../src/shared/origins.js';

describe('toMatchPattern', () => {
    it.each([
        ['https://pad.acme.dev/', 'https://pad.acme.dev/*'],
        ['http://localhost:3030', 'http://localhost:3030/*'],
        ['https://pad.acme.dev/some/path?x=1#h', 'https://pad.acme.dev/*'],
        ['ftp://pad.acme.dev', null],
        ['*.acme.dev', null],
        ['https://*.acme.dev/', null],
        ['not a url', null],
        ['', null],
    ])('%s -> %s', (i, o) => {
        expect(toMatchPattern(i)).toBe(o);
    });
});

function fake(registered: string[], isGranted: (p: string) => boolean = () => true) {
    const scripting = {
        getRegisteredContentScripts: vi.fn(async () => registered.map(id => ({id}))),
        registerContentScripts: vi.fn(async () => {}),
        unregisterContentScripts: vi.fn(async () => {}),
    };
    const permissions = {contains: vi.fn(async ({origins}: {origins: string[]}) => isGranted(origins[0]))};
    return {scripting, permissions};
}

describe('syncContentScripts', () => {
    it('registers bridge (MAIN) and relay for new granted origins, mirroring the manifest', async () => {
        const c = fake([]);
        await syncContentScripts(['https://pad.acme.dev/'], c);
        const [scripts] = c.scripting.registerContentScripts.mock.calls[0] as unknown as [any[]];
        expect(scripts).toEqual([
            {
                id: 'bridge-https_3a_2f_2fpad_2eacme_2edev_2f_2a', matches: ['https://pad.acme.dev/*'], js: ['src/page/bridge.js'], world: 'MAIN', runAt: 'document_idle',
            },
            {
                id: 'relay-https_3a_2f_2fpad_2eacme_2edev_2f_2a', matches: ['https://pad.acme.dev/*'], js: ['src/content/relay.js'], runAt: 'document_idle',
            },
        ]);
        expect(c.scripting.unregisterContentScripts).not.toHaveBeenCalled();
    });
    it('gives distinct ids to origins differing only in punctuation (e.g. a-b.dev vs a.b.dev)', async () => {
        const c = fake([]);
        await syncContentScripts(['https://a-b.dev/', 'https://a.b.dev/'], c);
        const [scripts] = c.scripting.registerContentScripts.mock.calls[0] as unknown as [any[]];
        expect(scripts).toHaveLength(4);
        expect(new Set(scripts.map(s => s.id)).size).toBe(4);
    });
    it('serializes concurrent syncContentScripts calls so they do not register duplicate ids', async () => {
        const registered = new Set<string>();
        const c = {
            scripting: {
                getRegisteredContentScripts: vi.fn(async () => [...registered].map(id => ({id}))),
                registerContentScripts: vi.fn(async (list: Array<{id: string}>) => {
                    for (const item of list) {
                        if (registered.has(item.id)) {
                            throw new Error(`Duplicate script ID: ${item.id}`);
                        }

                        registered.add(item.id);
                    }
                }),
                unregisterContentScripts: vi.fn(async ({ids}: {ids: string[]}) => {
                    for (const id of ids) {
                        registered.delete(id);
                    }
                }),
            },
            permissions: {contains: vi.fn(async () => true)},
        };
        await Promise.all([syncContentScripts(['https://pad.acme.dev/'], c), syncContentScripts(['https://pad.acme.dev/'], c)]);
        expect(c.scripting.registerContentScripts).toHaveBeenCalledTimes(1);
    });
    it('unregisters stale ids and leaves unrelated and current ones alone', async () => {
        const c = fake(['bridge-https_3a_2f_2fa_2edev_2f_2a', 'relay-https_3a_2f_2fa_2edev_2f_2a', 'bridge-https___old_dev__', 'relay-https___old_dev__', 'other']);
        await syncContentScripts(['https://a.dev'], c);
        expect(c.scripting.unregisterContentScripts).toHaveBeenCalledWith({ids: ['bridge-https___old_dev__', 'relay-https___old_dev__']});
        expect(c.scripting.registerContentScripts).not.toHaveBeenCalled();
    });
    it('skips origins whose permission is not granted, and invalid ones', async () => {
        const c = fake([], p => p.includes('yes'));
        await syncContentScripts(['https://yes.dev', 'https://no.dev', 'ftp://x'], c);
        const [scripts] = c.scripting.registerContentScripts.mock.calls[0] as unknown as [any[]];
        expect(scripts.map(s => s.matches[0])).toEqual(['https://yes.dev/*', 'https://yes.dev/*']);
    });
    it('is a no-op with nothing to do', async () => {
        const c = fake([]);
        await syncContentScripts([], c);
        expect(c.scripting.registerContentScripts).not.toHaveBeenCalled();
        expect(c.scripting.unregisterContentScripts).not.toHaveBeenCalled();
    });
    it('never registers duplicates of the manifest\'s built-in matches', async () => {
        const c = fake([]);
        await syncContentScripts(['https://rustpad.io', 'https://rustpad.io/pad/1'], c);
        expect(c.scripting.registerContentScripts).not.toHaveBeenCalled();
        expect(c.permissions.contains).not.toHaveBeenCalled();
    });
    it('removes previously registered duplicates of built-in matches', async () => {
        const c = fake(['bridge-https___rustpad_io__', 'relay-https___rustpad_io__']);
        await syncContentScripts(['https://rustpad.io'], c);
        expect(c.scripting.unregisterContentScripts).toHaveBeenCalledWith({ids: ['bridge-https___rustpad_io__', 'relay-https___rustpad_io__']});
    });
});

describe('BUILTIN_MATCHES', () => {
    it('equals the manifest content_scripts matches', () => {
        const m = JSON.parse(readFileSync('static/manifest.json', 'utf8'));
        const all = new Set(m.content_scripts.flatMap((c: any) => c.matches));
        expect([...all]).toEqual([...BUILTIN_MATCHES]);
    });
    it('isBuiltinPattern and isPadUrl', () => {
        expect(isBuiltinPattern('https://rustpad.io/*')).toBe(true);
        expect(isBuiltinPattern('https://pad.acme.dev/*')).toBe(false);
        expect(isPadUrl('https://rustpad.io/#abc', [])).toBe(true);
        expect(isPadUrl('https://pad.acme.dev/room', ['https://pad.acme.dev/*'])).toBe(true);
        expect(isPadUrl('https://google.com/', ['https://pad.acme.dev/*'])).toBe(false);
        expect(isPadUrl('chrome://settings', ['https://pad.acme.dev/*'])).toBe(false);
    });
});

describe('injectIntoOpenTabs', () => {
    function fakeTabs(tabIds: number[], isGranted: (p: string) => boolean = () => true, failFor: number[] = []) {
        const calls: Array<{tabId: number; files: string[]; world?: string}> = [];
        return {
            calls,
            tabs: {query: vi.fn(async (_q: {url: string[]}) => tabIds.map(id => ({id})))},
            scripting: {
                executeScript: vi.fn(async (i: {target: {tabId: number}; files: string[]; world?: string}) => {
                    if (failFor.includes(i.target.tabId)) {
                        throw new Error('Cannot access contents of the page');
                    }

                    calls.push({tabId: i.target.tabId, files: i.files, world: i.world});
                    return [];
                }),
            },
            permissions: {contains: vi.fn(async ({origins}: {origins: string[]}) => isGranted(origins[0]))},
        };
    }

    it('queries rustpad.io plus granted custom origins', async () => {
        const c = fakeTabs([], p => p.includes('yes'));
        await injectIntoOpenTabs(['https://yes.dev', 'https://no.dev'], c);
        expect(c.tabs.query).toHaveBeenCalledWith({url: ['https://rustpad.io/*', 'https://yes.dev/*']});
    });

    it('injects the MAIN-world bridge first, then the relay, into each open pad tab', async () => {
        const c = fakeTabs([4, 9]);
        await injectIntoOpenTabs([], c);
        expect(c.calls).toEqual([
            {tabId: 4, files: ['src/page/bridge.js'], world: 'MAIN'},
            {tabId: 4, files: ['src/content/relay.js'], world: undefined},
            {tabId: 9, files: ['src/page/bridge.js'], world: 'MAIN'},
            {tabId: 9, files: ['src/content/relay.js'], world: undefined},
        ]);
    });

    it('keeps going when one tab cannot be scripted', async () => {
        const c = fakeTabs([4, 9], () => true, [4]);
        await injectIntoOpenTabs([], c);
        expect(c.calls.map(x => x.tabId)).toEqual([9, 9]);
    });
});

describe('openPadTabIds', () => {
    it('returns ids of open tabs on rustpad.io plus granted custom origins', async () => {
        const query = vi.fn(async (_q: {url: string[]}) => [{id: 3}, {}, {id: 8}]);
        const c = {
            tabs: {query},
            permissions: {contains: vi.fn(async ({origins}: {origins: string[]}) => origins[0].includes('yes'))},
        };
        await expect(openPadTabIds(['https://yes.dev', 'https://no.dev'], c)).resolves.toEqual([3, 8]);
        expect(query).toHaveBeenCalledWith({url: ['https://rustpad.io/*', 'https://yes.dev/*']});
    });
});
