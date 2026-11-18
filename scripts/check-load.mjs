// Loads dist/ as an unpacked extension in headless Chromium and confirms its service worker starts.
// Chromium 137+ ignores --load-extension, so use the CDP Extensions.loadUnpacked path via puppeteer.
import puppeteer from "puppeteer-core";
import { resolve, join } from "node:path";
import { cpSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

// Copy dist so missing html pages (added in later tasks) can be stubbed without touching dist/.
const dist = mkdtempSync(join(tmpdir(), "ext-"));
cpSync(resolve("dist"), dist, { recursive: true });
for (const f of ["sidepanel.html", "options.html"]) {
  if (!existsSync(join(dist, f))) writeFileSync(join(dist, f), "<!doctype html><title>stub</title>");
}
const browser = await puppeteer.launch({
  executablePath: "/usr/bin/chromium",
  headless: "new",
  pipe: true,
  enableExtensions: true,
  args: ["--no-sandbox"],
});
try {
  const id = await browser.installExtension(dist);
  console.log("installed extension id:", id);
  const target = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().startsWith(`chrome-extension://${id}/`), { timeout: 15000 });
  console.log("extension service worker:", target.url());
} finally {
  await browser.close();
}
