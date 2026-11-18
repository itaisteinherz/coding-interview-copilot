export type Settings = {
  apiKey: string;
  model: string;
  autoAnalyze: boolean;
  autoIdleMs: number;
  customOrigins: string[];
  baseUrl: string;
};

// Any OpenAI-compatible Responses API works; these presets just fill baseUrl + model in the options page.
export const PROVIDER_PRESETS = {
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-6.2-astra" },
  together: { label: "Together AI", baseUrl: "https://api.together.ai/v1", model: "zai-org/GLM-5.3" },
} as const;

export const DEFAULT_SETTINGS: Settings = {
  apiKey: "",
  model: "gpt-6.2-astra",
  autoAnalyze: false,
  autoIdleMs: 20000,
  customOrigins: [],
  baseUrl: PROVIDER_PRESETS.openai.baseUrl,
};

const KEY = "settings";

export async function getSettings(): Promise<Settings> {
  const got = await chrome.storage.local.get(KEY);
  return { ...DEFAULT_SETTINGS, ...((got[KEY] as Partial<Settings> | undefined) ?? {}) };
}

export async function saveSettings(p: Partial<Settings>): Promise<void> {
  const current = await getSettings();
  await chrome.storage.local.set({ [KEY]: { ...current, ...p } });
}
