export type Settings = {
  apiKey: string;
  model: string;
  autoAnalyze: boolean;
  autoIdleMs: number;
  customOrigins: string[];
};

export const DEFAULT_SETTINGS: Settings = {
  apiKey: "",
  model: "gpt-6.2-astra",
  autoAnalyze: false,
  autoIdleMs: 20000,
  customOrigins: [],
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
