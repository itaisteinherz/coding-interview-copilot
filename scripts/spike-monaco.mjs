import puppeteer from 'puppeteer-core';

const url = `https://rustpad.io/#spike-${Math.random().toString(36).slice(2, 10)}`;
const snippet = 'function add(a, b) { return a + b; }';
const browser = await puppeteer.launch({
    executablePath: '/usr/bin/chromium',
    headless: 'new',
    args: ['--no-sandbox'],
});
try {
    const page = await browser.newPage();
    await page.goto(url, {waitUntil: 'networkidle2', timeout: 60_000});
    await page.waitForSelector('.monaco-editor', {timeout: 30_000});
    await page.click('.monaco-editor .view-lines');
    await page.keyboard.type(snippet);
    await new Promise(r => {
        setTimeout(r, 2000);
    });
    console.log('url:', url, 'typed length:', snippet.length);
    console.log(
        'models:',
        JSON.stringify(await page.evaluate(() => window.monaco?.editor.getModels().map(m => [m.getLanguageId(), m.getValue().length, m.getVersionId()]))),
    );
    console.log('editors:', JSON.stringify(await page.evaluate(() => window.monaco?.editor.getEditors().length)));
    console.log('typeof window.monaco:', await page.evaluate(() => typeof window.monaco));
    console.log(
        'window keys matching /monaco/i:',
        JSON.stringify(await page.evaluate(() => Object.getOwnPropertyNames(window).filter(k => /monaco/iu.test(k)))),
    );
} finally {
    await browser.close();
}
