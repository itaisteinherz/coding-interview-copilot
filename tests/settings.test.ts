import {
    beforeEach,
    describe,
    expect,
    it,
} from 'vitest';
import {
    PROVIDER_PRESETS,
    activeApiKey,
    getSettings,
    originOf,
    saveSettings,
} from '../src/settings.js';

beforeEach(() => {
    const data: Record<string, unknown> = {};
    (globalThis as any).chrome = {
        storage: {
            local: {
                get: async (k: string) => (Object.hasOwn(data, k) ? {[k]: data[k]} : {}),
                async set(o: Record<string, unknown>) {
                    Object.assign(data, o);
                },
            },
        },
    };
});

describe('settings', () => {
    it('returns defaults when empty', async () => {
        expect(await getSettings()).toEqual({
            apiKeys: {}, model: 'gpt-6.2-astra', autoAnalyze: false, autoIdleMs: 20_000, customOrigins: [], baseUrl: 'https://api.openai.com/v1', highlightInEditor: true,
        });
    });
    it('defaults highlightInEditor to true for stored settings without it', async () => {
        await chrome.storage.local.set({settings: {model: 'm'}});
        const s = await getSettings();
        expect(s.highlightInEditor).toBe(true);
    });
    it('merges saved partials over defaults', async () => {
        await saveSettings({apiKeys: {'https://api.openai.com': 'sk-1'}});
        await saveSettings({autoAnalyze: true});
        const s = await getSettings();
        expect(activeApiKey(s)).toBe('sk-1');
        expect(s.autoAnalyze).toBe(true);
        expect(s.model).toBe('gpt-6.2-astra');
    });
    it('keys are per origin: switching provider does not reuse the old key', async () => {
        await saveSettings({apiKeys: {'https://api.openai.com': 'sk-1'}});
        expect(activeApiKey(await getSettings())).toBe('sk-1');
        await saveSettings({baseUrl: 'https://api.together.ai/v1'});
        expect(activeApiKey(await getSettings())).toBe('');
        expect(originOf('https://api.together.ai/v1/')).toBe('https://api.together.ai');
    });
    it('migrates a legacy apiKey to the origin of the stored baseUrl', async () => {
        await chrome.storage.local.set({settings: {apiKey: 'old', baseUrl: 'https://api.together.ai/v1'}});
        const s = await getSettings();
        expect(s.apiKeys).toEqual({'https://api.together.ai': 'old'});
        expect('apiKey' in s).toBe(false);
        await saveSettings({autoAnalyze: true});
        expect(((await chrome.storage.local.get('settings')) as any).settings.apiKey).toBeUndefined();
    });
    it('exposes provider presets', () => {
        expect(PROVIDER_PRESETS.openai).toMatchObject({baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.2-astra'});
        expect(PROVIDER_PRESETS.together).toMatchObject({baseUrl: 'https://api.together.ai/v1', model: 'zai-org/GLM-5.3'});
    });
});
