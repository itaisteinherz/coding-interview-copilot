import { beforeEach, describe, expect, it } from "vitest";
import { PROVIDER_PRESETS, getSettings, saveSettings } from "../src/settings";

beforeEach(() => {
  const data: Record<string, unknown> = {};
  (globalThis as any).chrome = {
    storage: {
      local: {
        get: async (k: string) => (k in data ? { [k]: data[k] } : {}),
        set: async (o: Record<string, unknown>) => void Object.assign(data, o),
      },
    },
  };
});

describe("settings", () => {
  it("returns defaults when empty", async () => {
    expect(await getSettings()).toEqual({
      apiKey: "", model: "gpt-6.2-astra", autoAnalyze: false, autoIdleMs: 20000, customOrigins: [], baseUrl: "https://api.openai.com/v1",
    });
  });
  it("merges saved partials over defaults", async () => {
    await saveSettings({ apiKey: "sk-1" });
    await saveSettings({ autoAnalyze: true });
    const s = await getSettings();
    expect(s.apiKey).toBe("sk-1");
    expect(s.autoAnalyze).toBe(true);
    expect(s.model).toBe("gpt-6.2-astra");
  });
  it("exposes provider presets", () => {
    expect(PROVIDER_PRESETS.openai).toMatchObject({ baseUrl: "https://api.openai.com/v1", model: "gpt-6.2-astra" });
    expect(PROVIDER_PRESETS.together).toMatchObject({ baseUrl: "https://api.together.ai/v1", model: "zai-org/GLM-5.3" });
  });
});
