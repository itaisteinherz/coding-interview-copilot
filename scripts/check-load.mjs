// Loads dist/ as an unpacked extension in headless Chromium and confirms its service worker starts.
// Chromium 137+ ignores --load-extension, so use the CDP Extensions.loadUnpacked path via puppeteer.
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const dist = path.resolve('dist');
const browser = await puppeteer.launch({
    executablePath: '/usr/bin/chromium',
    headless: 'new',
    pipe: true,
    enableExtensions: true,
    args: ['--no-sandbox'],
});
try {
    const id = await browser.installExtension(dist);
    console.log('installed extension id:', id);
    const target = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${id}/`), {timeout: 15_000});
    console.log('extension service worker:', target.url());
} finally {
    await browser.close();
}
