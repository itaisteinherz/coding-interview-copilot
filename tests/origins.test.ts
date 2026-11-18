import {readFileSync} from 'node:fs';
import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {
    BUILTIN_MATCHES,
    isBuiltinPattern,
    syncContentScripts,
    toMatchPattern,
} from '../src/background/origins.js';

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
                id: 'bridge-https___pad_acme_dev__', matches: ['https://pad.acme.dev/*'], js: ['src/page/bridge.js'], world: 'MAIN', runAt: 'document_idle',
            },
            {
                id: 'relay-https___pad_acme_dev__', matches: ['https://pad.acme.dev/*'], js: ['src/content/relay.js'], runAt: 'document_idle',
            },
        ]);
        expect(c.scripting.unregisterContentScripts).not.toHaveBeenCalled();
    });
    it('unregisters stale ids and leaves unrelated and current ones alone', async () => {
        const c = fake(['bridge-https___a_dev__', 'relay-https___a_dev__', 'bridge-https___old_dev__', 'relay-https___old_dev__', 'other']);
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
    it('isBuiltinPattern', () => {
        expect(isBuiltinPattern('https://rustpad.io/*')).toBe(true);
        expect(isBuiltinPattern('https://pad.acme.dev/*')).toBe(false);
    });
});
