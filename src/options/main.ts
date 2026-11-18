import { isBuiltinPattern, toMatchPattern } from "../background/origins";
import { checkKey } from "../review/client";
import { PROVIDER_PRESETS, activeApiKey, getSettings, originOf, saveSettings } from "../settings";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const setMsg = (id: string, text: string, cls = "") => {
  const el = $(id);
  el.textContent = text;
  el.className = `msg ${cls}`.trim();
};

type PresetKey = keyof typeof PROVIDER_PRESETS;
const presetFor = (baseUrl: string): PresetKey | "custom" =>
  (Object.keys(PROVIDER_PRESETS) as PresetKey[]).find((k) => PROVIDER_PRESETS[k].baseUrl === baseUrl) ?? "custom";

/** Base URLs must be https and parseable; returns the cleaned URL or null. */
function cleanBaseUrl(v: string): string | null {
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" ? v.trim().replace(/\/+$/, "") : null;
  } catch {
    return null;
  }
}

async function saveKeyFor(baseUrl: string, key: string): Promise<void> {
  const s = await getSettings();
  const apiKeys = { ...s.apiKeys };
  if (key) apiKeys[originOf(baseUrl)] = key;
  else delete apiKeys[originOf(baseUrl)];
  await saveSettings({ apiKeys });
}

/** Switching provider/base URL: persist it and show the key stored for the new origin (never the old one). */
async function applyBaseUrl(url: string, model?: string): Promise<void> {
  await saveSettings(model === undefined ? { baseUrl: url } : { baseUrl: url, model });
  $<HTMLInputElement>("apiKey").value = activeApiKey(await getSettings());
}

async function saveBaseUrl(): Promise<boolean> {
  const url = cleanBaseUrl($<HTMLInputElement>("baseUrl").value);
  if (!url) {
    setMsg("baseUrlMsg", "Base URL must be a valid https:// URL.", "error");
    return false;
  }
  setMsg("baseUrlMsg", "");
  await applyBaseUrl(url);
  $<HTMLSelectElement>("provider").value = presetFor(url);
  return true;
}

async function renderOrigins(): Promise<void> {
  const list = $("origins");
  list.textContent = "";
  for (const origin of (await getSettings()).customOrigins) {
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = origin;
    const rm = document.createElement("button");
    rm.type = "button";
    rm.textContent = "Remove";
    rm.addEventListener("click", () => void removeOrigin(origin));
    li.append(span, rm);
    list.append(li);
  }
}

async function removeOrigin(origin: string): Promise<void> {
  const s = await getSettings();
  await saveSettings({ customOrigins: s.customOrigins.filter((o) => o !== origin) });
  if (isBuiltinPattern(origin)) return renderOrigins(); // required host permission: never remove
  try {
    await chrome.permissions.remove({ origins: [origin] });
  } catch {
    // permission may already be gone
  }
  await renderOrigins();
}

async function addOrigin(): Promise<void> {
  const pattern = toMatchPattern($<HTMLInputElement>("originInput").value);
  if (!pattern) return setMsg("originMsg", "Enter a full http(s) URL such as https://pad.example.com (no wildcards).", "error");
  if (isBuiltinPattern(pattern)) return setMsg("originMsg", "Already supported.", "error");
  const granted = await chrome.permissions.request({ origins: [pattern] });
  if (!granted) return setMsg("originMsg", "Permission was not granted; origin not added.", "error");
  const s = await getSettings();
  if (!s.customOrigins.includes(pattern)) await saveSettings({ customOrigins: [...s.customOrigins, pattern] });
  $<HTMLInputElement>("originInput").value = "";
  setMsg("originMsg", `Added ${pattern}.`, "ok");
  await renderOrigins();
}

async function testKey(): Promise<void> {
  const baseUrl = cleanBaseUrl($<HTMLInputElement>("baseUrl").value);
  if (!baseUrl) return setMsg("testMsg", "Base URL must be a valid https:// URL.", "error");
  setMsg("testMsg", "Testing...");
  const err = await checkKey({ apiKey: $<HTMLInputElement>("apiKey").value.trim(), model: $<HTMLInputElement>("model").value.trim(), baseUrl });
  if (err) setMsg("testMsg", `${err.kind}: ${err.message}`, "error");
  else setMsg("testMsg", "OK", "ok");
}

async function init(): Promise<void> {
  const s = await getSettings();
  $<HTMLInputElement>("apiKey").value = activeApiKey(s);
  $<HTMLInputElement>("model").value = s.model;
  $<HTMLInputElement>("baseUrl").value = s.baseUrl;
  $<HTMLSelectElement>("provider").value = presetFor(s.baseUrl);

  $("apiKey").addEventListener("blur", async () => {
    // The key belongs to the provider shown in the form; fall back to the stored one if the URL field is invalid.
    const url = cleanBaseUrl($<HTMLInputElement>("baseUrl").value) ?? (await getSettings()).baseUrl;
    await saveKeyFor(url, $<HTMLInputElement>("apiKey").value.trim());
  });
  $("model").addEventListener("blur", () => void saveSettings({ model: $<HTMLInputElement>("model").value.trim() }));
  $("baseUrl").addEventListener("blur", () => void saveBaseUrl());
  $("provider").addEventListener("change", () => {
    const k = $<HTMLSelectElement>("provider").value;
    if (k === "custom") return;
    const p = PROVIDER_PRESETS[k as PresetKey];
    $<HTMLInputElement>("baseUrl").value = p.baseUrl;
    $<HTMLInputElement>("model").value = p.model;
    setMsg("baseUrlMsg", "");
    void applyBaseUrl(p.baseUrl, p.model);
  });
  $("test").addEventListener("click", () => void testKey());
  $("addOrigin").addEventListener("click", () => void addOrigin());
  await renderOrigins();
}

if (typeof chrome !== "undefined" && chrome.storage?.local) void init();
