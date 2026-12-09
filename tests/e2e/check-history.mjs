// E2E check of the code history on the real rustpad.io, with the mock LLM (tests/e2e/mock-llm.mjs):
// a candidate browser (no extension) types in three bursts, the interviewer (extension) analyzes twice,
// then the History page must show one session with the bursts' snapshots and both reviews, and export Markdown.
//
//   npm run build && node tests/e2e/check-history.mjs [outDir]
//
// Writes history-light.png, history-dark.png, panel-header.png and the exported interview-*.md to outDir (default demo-output/history).
import {
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import {startMockLlm} from './mock-llm.mjs';

/* global chrome -- only referenced inside page.evaluate callbacks, which run in an extension page */

const outDir = path.resolve(process.argv[2] ?? 'demo-output/history');
mkdirSync(outDir, {recursive: true});
const dist = path.resolve('dist');
const sleep = ms => new Promise(r => {
    setTimeout(r, ms);
});
const checks = [];
const check = (name, ok, detail = '') => {
    checks.push({name, ok, detail});
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const BURSTS = [
    ['class LRUCache:', '    def __init__(self, capacity):'],
    [
        '        self.capacity = capacity',
        '        self.data = {}',
        '',
        '    def put(self, k, v):',
        '        if len(self.data) >= self.capacity:',
        '            self.data.pop(next(iter(self.data)))',
        '        self.data[k] = v',
    ],
    ['', '    def full(self):', '        return len(self.data) > self.capacity  # ```fence``` test'],
];

const launch = (dir, extension) => puppeteer.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/chromium', headless: 'new', pipe: true, enableExtensions: extension, userDataDir: dir, defaultViewport: null, args: ['--no-sandbox'],
});

async function typeLines(page, lines, {first}) {
    for (const [n, line] of lines.entries()) {
        if (!first || n > 0) {
            await page.keyboard.press('Enter');
        }

        await page.keyboard.type(line, {delay: 8});
    }
}

async function analyze(panel) {
    await panel.click('#analyze');
    await panel.waitForSelector('ol.progress', {timeout: 10_000});
    await panel.waitForFunction(() => !document.querySelector('ol.progress') && document.querySelector('#score[data-score]') && !document.querySelector('.stale'), {timeout: 30_000});
    // The header badge reads "4 → 5 ▲1"; its data-score is the shown review's score, written like History writes it.
    return panel.$eval('#score', element => `${element.dataset.score} / 5`);
}

const temporaryA = mkdtempSync(path.join(tmpdir(), 'cic-hist-a-'));
const temporaryB = mkdtempSync(path.join(tmpdir(), 'cic-hist-b-'));
const mock = await startMockLlm({delayMs: 800});
let A;
let B;
try {
    A = await launch(temporaryA, true);
    const id = await A.installExtension(dist);
    await A.waitForTarget(t => t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${id}/`), {timeout: 15_000});
    const setup = await A.newPage();
    await setup.goto(`chrome-extension://${id}/options.html`);
    check('options page shows "Record code history" checked by default', await setup.$eval('#recordHistory', element => element.checked));
    await setup.evaluate(s => chrome.storage.local.set({settings: s}), {
        apiKeys: {[new URL(mock.baseUrl).origin]: 'mock-key'}, baseUrl: mock.baseUrl, model: 'mock-model', autoAnalyze: false, reasoningEffort: 'low',
    });

    const pad = `https://rustpad.io/#copilot-history-${Math.random().toString(36).slice(2, 8)}`;
    console.log('pad:', pad);
    const padA = await A.newPage();
    await padA.goto(pad, {waitUntil: 'networkidle2', timeout: 60_000});
    await padA.waitForSelector('.monaco-editor', {timeout: 30_000});
    const tabId = await setup.evaluate(async () => {
        const tabs = await chrome.tabs.query({url: 'https://rustpad.io/*'});
        return tabs[0]?.id;
    });
    await setup.close();

    B = await launch(temporaryB, false);
    const padB = await B.newPage();
    await padB.goto(pad, {waitUntil: 'networkidle2', timeout: 60_000});
    await padB.waitForSelector('.monaco-editor', {timeout: 30_000});
    await padB.evaluate(() => window.monaco.editor.getEditors()[0].updateOptions({
        autoClosingBrackets: 'never', autoClosingQuotes: 'never', autoIndent: 'none', quickSuggestions: false, acceptSuggestionOnEnter: 'off',
    }));
    await padB.click('.monaco-editor .view-lines');

    const panel = await A.newPage();
    await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
    await sleep(1000);

    // Burst 1, with a 1.5 s pause inside it: two bridge snapshots < 5 s apart that must coalesce into one.
    await typeLines(padB, BURSTS[0].slice(0, 1), {first: true});
    await sleep(1500);
    await typeLines(padB, BURSTS[0].slice(1), {first: false});
    await sleep(7000);
    await typeLines(padB, BURSTS[1], {first: false});
    await sleep(7000);
    const score1 = await analyze(panel);
    await typeLines(padB, BURSTS[2], {first: false});
    await sleep(7000);
    const score2 = await analyze(panel);
    console.log('scores:', score1, score2);
    const finalCode = await padA.evaluate(() => window.monaco.editor.getModels()[0].getValue());

    await panel.setViewport({width: 420, height: 300});
    await panel.screenshot({path: path.join(outDir, 'panel-header.png')});
    // Open the History page from the panel's header icon: it opens on this pad's session (?pad=).
    const historyTarget = A.waitForTarget(t => t.url().startsWith(`chrome-extension://${id}/history.html`), {timeout: 10_000});
    await panel.click('#history');
    const target = await historyTarget;
    check('the panel opens History on this pad (?pad=)', new URL(target.url()).searchParams.get('pad') === pad, target.url());
    const history = await target.page();
    await history.setViewport({width: 1200, height: 900});
    await history.waitForSelector('button.session', {timeout: 10_000});
    await sleep(500);
    const shown = await history.evaluate(() => ({
        sessions: [...document.querySelectorAll('button.session')].map(b => b.textContent.replaceAll(/\s+/gu, ' ').trim()),
        url: document.querySelector('.detail-head .url')?.textContent,
        steps: [...document.querySelectorAll('ol.rail > li.step')].map(step => ({
            review: step.classList.contains('review'),
            score: step.querySelector('.step-score')?.textContent?.trim() ?? '',
            summary: step.querySelector('.step-summary')?.textContent?.trim() ?? '',
        })),
        openDrawers: document.querySelectorAll('.code-drawer').length,
    }));
    console.log(JSON.stringify(shown, null, 2));
    check('one session, for this pad (URL incl. hash)', shown.sessions.length === 1 && shown.url === pad, shown.url);
    check(
        'progress rail shows both reviews with their scores and summaries',
        shown.steps.length === 2
        && shown.steps.every(s => s.review && s.summary.length > 0)
        && shown.steps[0].score === score1
        && shown.steps[1].score === score2,
        shown.steps.map(s => `${s.score}: ${s.summary}`).join(' | '),
    );
    check('code drawers start collapsed', shown.openDrawers === 0, `${shown.openDrawers} open`);

    await history.click('ol.rail > li.step:last-child button.step-btn');
    const lastCode = await history.evaluate(() => [...document.querySelectorAll('ol.rail > li.step')].at(-1)?.querySelectorAll(':scope .code-drawer .line .text').length);
    check('final step View code drawer shows every line of the pad', lastCode === finalCode.split('\n').length, `${lastCode} lines`);

    const stored = await history.evaluate(async () => {
        const all = await chrome.storage.local.get(null);
        const sessions = Object.entries(all).filter(([k]) => k.startsWith('history:session:')).map(([, v]) => v);
        return sessions.map(s => ({snapshots: s.snapshots.map(x => x.code), reviews: s.reviews.map(r => r.snapshotSeq), seqs: s.snapshots.map(x => x.seq)}));
    });
    check('one snapshot per burst (the in-burst pause coalesced)', stored[0]?.snapshots.length === 3, String(stored[0]?.snapshots.length));
    check('stored final snapshot equals the pad text', stored[0]?.snapshots.at(-1) === finalCode);
    check('each review references a stored snapshot', stored[0]?.reviews.every(seq => stored[0].seqs.includes(seq)));

    // Export: let the page's Blob download land in outDir.
    for (const f of readdirSync(outDir)) {
        if (f.endsWith('.md')) {
            rmSync(path.join(outDir, f));
        }
    }

    const cdp = await history.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', {behavior: 'allow', downloadPath: outDir});
    await history.click('button.primary');
    let md;
    for (let i = 0; !md && i < 50; i++) {
        await sleep(100);
        md = readdirSync(outDir).find(f => /^interview-.*\.md$/u.test(f));
    }

    check('Export Markdown downloads interview-<pad>-<date>.md', Boolean(md), md);
    if (md) {
        const text = readFileSync(path.join(outDir, md), 'utf8');
        check('export has 3 code headings and 2 review headings', (text.match(/^### .* — Code /gmu) ?? []).length === 3 && (text.match(/^### .* — Review: /gmu) ?? []).length === 2);
        check('export uses a longer fence around code containing ```', /^````\w*\n[\s\S]*```fence```/mu.test(text));
        check('export has diff blocks', text.includes('```diff\n'));
    }

    await history.screenshot({path: path.join(outDir, 'history-light.png'), fullPage: true});
    await history.emulateMediaFeatures([{name: 'prefers-color-scheme', value: 'dark'}]);
    await sleep(300);
    await history.screenshot({path: path.join(outDir, 'history-dark.png'), fullPage: true});
} finally {
    await A?.close().catch(() => {});
    await B?.close().catch(() => {});
    await mock.close();
    rmSync(temporaryA, {recursive: true, force: true});
    rmSync(temporaryB, {recursive: true, force: true});
}

const failed = checks.filter(c => !c.ok);
console.log(`${checks.length - failed.length}/${checks.length} checks passed; output in ${outDir}`);
process.exit(failed.length > 0 ? 1 : 0);
