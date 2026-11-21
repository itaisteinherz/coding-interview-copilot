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
    isAnthropic,
    isLocal,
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

const scoreScale = async () => {
    const settings = await getSettings();
    return settings.scoreScale;
};

const effort = async () => {
    const {reasoningEffort} = await getSettings();
    return reasoningEffort;
};

describe('settings', () => {
    it('returns defaults when empty', async () => {
        expect(await getSettings()).toEqual({
            apiKeys: {}, model: 'gpt-6.2-astra', autoAnalyze: true, customOrigins: [], baseUrl: 'https://api.openai.com/v1', highlightInEditor: true, reasoningEffort: 'low', recordHistory: true, scoreScale: {min: 1, max: 5},
        });
    });
    it('defaults the score range to 1-5, keeps a valid stored one and drops an invalid one', async () => {
        await chrome.storage.local.set({settings: {model: 'm'}});
        expect(await scoreScale()).toEqual({min: 1, max: 5});
        await chrome.storage.local.set({settings: {scoreScale: {min: 0, max: 100}}});
        expect(await scoreScale()).toEqual({min: 0, max: 100});
        for (const bad of [{min: 4, max: 5}, {min: 0, max: 200}, {min: '1', max: '5'}, null, 'x']) {
            // eslint-disable-next-line no-await-in-loop -- one stored value at a time
            await chrome.storage.local.set({settings: {scoreScale: bad}});
            // eslint-disable-next-line no-await-in-loop -- one stored value at a time
            expect(await scoreScale()).toEqual({min: 1, max: 5});
        }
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
    it('applies two saves that run at the same time, so neither update is lost', async () => {
        await Promise.all([saveSettings({model: 'm'}), saveSettings({autoAnalyze: false})]);
        const s = await getSettings();
        expect(s.model).toBe('m');
        expect(s.autoAnalyze).toBe(false);
    });
    it('a failed save does not block the next one, and rejects only for its own caller', async () => {
        const realSet = chrome.storage.local.set;
        let isFirstWrite = true;
        chrome.storage.local.set = async (o: Record<string, unknown>) => {
            if (isFirstWrite) {
                isFirstWrite = false;
                throw new Error('quota');
            }

            return realSet(o);
        };

        const failed = saveSettings({model: 'bad'});
        const next = saveSettings({autoAnalyze: false});
        await expect(failed).rejects.toThrow('quota');
        await expect(next).resolves.toBeUndefined();
        const s = await getSettings();
        expect(s.model).toBe('gpt-6.2-astra');
        expect(s.autoAnalyze).toBe(false);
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

describe('provider kinds', () => {
    it('exposes the Anthropic and local presets', () => {
        expect(PROVIDER_PRESETS.anthropic).toEqual({label: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5'});
        expect(PROVIDER_PRESETS.ollama).toEqual({label: 'Ollama (local)', baseUrl: 'http://localhost:11434/v1', model: ''});
        expect(PROVIDER_PRESETS.lmstudio).toEqual({label: 'LM Studio (local)', baseUrl: 'http://localhost:1234/v1', model: ''});
    });
    it('isAnthropic matches only the Anthropic API origin', () => {
        expect(isAnthropic('https://api.anthropic.com')).toBe(true);
        expect(isAnthropic('https://api.anthropic.com/v1')).toBe(true);
        // eslint-disable-next-line unicorn/prefer-https -- plain http to the Anthropic host is not the Anthropic API
        expect(isAnthropic('http://api.anthropic.com')).toBe(false);
        expect(isAnthropic('https://api.anthropic.com.example.com')).toBe(false);
        expect(isAnthropic('https://api.openai.com/v1')).toBe(false);
        expect(isAnthropic('not a url')).toBe(false);
    });
    it('isLocal matches loopback hosts only', () => {
        expect(isLocal('http://localhost:11434/v1')).toBe(true);
        expect(isLocal('http://127.0.0.1:1234/v1')).toBe(true);
        expect(isLocal('http://[::1]:1234/v1')).toBe(true);
        expect(isLocal('https://localhost.example.com')).toBe(false);
        expect(isLocal('https://api.openai.com/v1')).toBe(false);
        expect(isLocal('not a url')).toBe(false);
    });
});
