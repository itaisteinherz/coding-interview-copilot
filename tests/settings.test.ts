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

const effort = async () => {
    const {reasoningEffort} = await getSettings();
    return reasoningEffort;
};

describe('settings', () => {
    it('returns defaults when empty', async () => {
        expect(await getSettings()).toEqual({
            apiKeys: {}, model: 'gpt-6.2-astra', autoAnalyze: false, customOrigins: [], baseUrl: 'https://api.openai.com/v1', highlightInEditor: true, reasoningEffort: 'low', recordHistory: true,
        });
    });
    it('defaults reasoningEffort to low when absent or invalid, keeps saved valid values', async () => {
        await chrome.storage.local.set({settings: {model: 'm'}});
        expect(await effort()).toBe('low');
        await chrome.storage.local.set({settings: {reasoningEffort: 'extreme'}});
        expect(await effort()).toBe('low');
        await chrome.storage.local.set({settings: {reasoningEffort: 'medium'}});
        expect(await effort()).toBe('medium');
        await chrome.storage.local.set({settings: {reasoningEffort: 'high'}});
        expect(await effort()).toBe('high');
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
    it('drops the retired autoIdleMs (old 20 s idle wait) from stored settings and keeps autoAnalyze', async () => {
        await chrome.storage.local.set({settings: {autoAnalyze: true, autoIdleMs: 20_000}});
        const s = await getSettings();
        expect(s.autoAnalyze).toBe(true);
        expect('autoIdleMs' in s).toBe(false);
        await saveSettings({model: 'm'});
        expect('autoIdleMs' in ((await chrome.storage.local.get('settings')) as any).settings).toBe(false);
    });
    it('exposes provider presets', () => {
        expect(PROVIDER_PRESETS.openai).toMatchObject({baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.2-astra'});
        expect(PROVIDER_PRESETS.together).toMatchObject({baseUrl: 'https://api.together.ai/v1', model: 'zai-org/GLM-5.3-Flash'});
    });
    it('keeps a model the user already saved when the preset default changes', async () => {
        await chrome.storage.local.set({settings: {baseUrl: 'https://api.together.ai/v1', model: 'zai-org/GLM-5.3'}});
        const {model} = await getSettings();
        expect(model).toBe('zai-org/GLM-5.3');
    });
});
