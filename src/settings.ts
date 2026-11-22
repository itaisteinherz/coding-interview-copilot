import {DEFAULT_SCALE, parseScale, type ScoreScale} from './shared/score.js';
import {noop} from './shared/noop.js';

export type ReasoningEffort = 'low' | 'medium' | 'high';
export const REASONING_EFFORTS: readonly ReasoningEffort[] = ['low', 'medium', 'high'];

export type Settings = {
    /**
  API keys by base-URL origin, so a key is only ever sent to the host it was entered for.
  */
    apiKeys: Record<string, string>;
    model: string;
    /**
  Re-review as the candidate types, at most one start per AUTO_SPACING_MS per tab.
  */
    autoAnalyze: boolean;
    customOrigins: string[];
    baseUrl: string;
    highlightInEditor: boolean;
    reasoningEffort: ReasoningEffort;
    /**
    Keep a local history of each pad's code and reviews (History page; deleted after 30 days).
    */
    recordHistory: boolean;
    /**
    The range reviews score in; each review keeps the range it was scored in.
    */
    scoreScale: ScoreScale;
};

// Anthropic uses the Claude Messages API; any other base URL must serve the OpenAI Responses API.
// These presets just fill baseUrl + model in the options page; local ones have no default model.
export const PROVIDER_PRESETS = {
    openai: {label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.2-astra'},
    together: {label: 'Together AI', baseUrl: 'https://api.together.ai/v1', model: 'zai-org/GLM-5.3-Flash'},
    anthropic: {label: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5'},
    ollama: {label: 'Ollama (local)', baseUrl: 'http://localhost:11434/v1', model: ''},
    lmstudio: {label: 'LM Studio (local)', baseUrl: 'http://localhost:1234/v1', model: ''},
} as const;

export const AUTO_SPACING_MS = 5000;

export const DEFAULT_SETTINGS: Settings = {
    apiKeys: {},
    model: 'gpt-6.2-astra',
    autoAnalyze: true,
    customOrigins: [],
    baseUrl: PROVIDER_PRESETS.openai.baseUrl,
    highlightInEditor: true,
    reasoningEffort: 'low',
    recordHistory: true,
    scoreScale: DEFAULT_SCALE,
};

export const SETTINGS_KEY = 'settings';

export function originOf(baseUrl: string): string {
    try {
        return new URL(baseUrl).origin;
    } catch {
        return baseUrl;
    }
}

export function isAnthropic(baseUrl: string): boolean {
    return originOf(baseUrl) === 'https://api.anthropic.com';
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
A model server on this computer (Ollama, LM Studio): it needs no API key.
*/
export function isLocal(baseUrl: string): boolean {
    try {
        return LOCAL_HOSTS.has(new URL(baseUrl).hostname);
    } catch {
        return false;
    }
}

/**
No key is needed for a local server; every other provider needs one.
*/
export const isMissingKey = (o: {apiKey: string; baseUrl: string}): boolean => o.apiKey.trim() === '' && !isLocal(o.baseUrl);

export function activeApiKey(s: Pick<Settings, 'apiKeys' | 'baseUrl'>): string {
    return s.apiKeys[originOf(s.baseUrl)] ?? '';
}

export async function getSettings(): Promise<Settings> {
    const got = await chrome.storage.local.get(SETTINGS_KEY);
    // AutoIdleMs (the old 20 s idle wait) is gone: dropped here so it is not saved back.
    const {apiKey: legacy, autoIdleMs: _idle, ...stored} = (got[SETTINGS_KEY] as (Partial<Settings> & {apiKey?: string; autoIdleMs?: unknown}) | undefined) ?? {};
    const s: Settings = {...DEFAULT_SETTINGS, ...stored, apiKeys: {...stored.apiKeys}};
    if (!REASONING_EFFORTS.includes(s.reasoningEffort)) {
        s.reasoningEffort = DEFAULT_SETTINGS.reasoningEffort;
    }

    // Settings from before the range was configurable have none: they get the 1-5 default, as does a broken value.
    const {min, max} = (s.scoreScale ?? {}) as {min?: unknown; max?: unknown};
    const scale = typeof min === 'number' && typeof max === 'number' ? parseScale(min, max) : {error: 'missing'};
    s.scoreScale = 'error' in scale ? DEFAULT_SETTINGS.scoreScale : scale;

    // Legacy single key: it was entered for whichever provider was stored, so bind it to that origin.
    const trimmedLegacy = legacy?.trim() ?? '';
    if (legacy !== undefined && trimmedLegacy !== '') {
        const o = originOf(s.baseUrl);
        s.apiKeys[o] ||= legacy;
    }

    return s;
}

// Each save reads what the one before it wrote, so two saves in a row cannot both start from the same old settings.
// This only orders saves made from one page; Options and the side panel are separate pages with their own queues.
let saveQueue: Promise<void> = Promise.resolve();

export async function saveSettings(p: Partial<Settings>): Promise<void> {
    const save = saveQueue.then(async () => {
        const current = await getSettings();
        await chrome.storage.local.set({[SETTINGS_KEY]: {...current, ...p}});
    });
    // The queue keeps going after a failed save; the failure still reaches this save's caller.
    saveQueue = save.catch(noop);
    return save;
}
