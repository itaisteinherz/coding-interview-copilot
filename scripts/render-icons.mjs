// Renders the extension icons in static/icons/ from the SVG sources in assets/icons/.
// Run after editing a source: `node scripts/render-icons.mjs` (needs Chromium, like the e2e scripts).
// 16 and 32 px have their own simpler drawings so they stay legible in the toolbar.
import {readFileSync} from 'node:fs';
import puppeteer from 'puppeteer-core';

const sizes = [
    [16, 'icon-16.svg'],
    [32, 'icon-32.svg'],
    [48, 'icon.svg'],
    [128, 'icon.svg'],
];

const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/chromium',
    args: ['--no-sandbox'],
});
try {
    const page = await browser.newPage();
    for (const [size, source] of sizes) {
        const svg = readFileSync(new URL(`../assets/icons/${source}`, import.meta.url), 'utf8');
        await page.setViewport({width: size, height: size});
        await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
        await page.screenshot({path: `static/icons/icon-${size}.png`, omitBackground: true});
        console.log(`static/icons/icon-${size}.png`);
    }
} finally {
    await browser.close();
}
