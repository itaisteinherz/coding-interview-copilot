// E2E check of pads on other sites, with the mock LLM (scripts/mock-llm.mjs): serves the fixture pads in
// scripts/fixtures/pads (Monaco exposed as window.monaco, CodeMirror 5, CodeMirror 6 in a current build and
// in one from before 6.39, all from a CDN at pinned versions) on http://127.0.0.1:<port>, adds that origin in
// Options, then for each pad: the panel gets a review, the highlights appear on the right lines, hovering a
// panel row adds the active highlight, clicking a row scrolls the editor, and the extension changes no text
// (the fixture counts the editor's change events) and sends nothing to the pad's site.
//
//   node scripts/check-pads.mjs        (builds first; needs network for the CDN scripts)
import {execFileSync} from 'node:child_process';
import {
    cpSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import {startMockLlm} from './mock-llm.mjs';

/* global chrome -- only referenced inside page.evaluate callbacks, which run in an extension page */

const sleep = ms => new Promise(r => {
    setTimeout(r, ms);
});
const checks = [];
const check = (name, ok, detail = '') => {
    checks.push({name, ok: Boolean(ok), detail});
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const issue = (line, endLine, severity, message) => ({
    line, endLine, severity, category: 'bug', message,
});
// Line numbers match scripts/fixtures/pads/code.js; lines 35-36 start below the 300 px editors.
const REVIEW = {
    score: 3,
    summary: {
        overall: 'Mock review for the pads check.', strengths: 'None yet.', weaknesses: 'Mock issues below.', complexity: 'O(n^2) time.',
    },
    issues: [
        issue(2, null, 'info', 'Line 2.'),
        issue(4, 5, 'error', 'Lines 4 to 5.'),
        issue(35, 36, 'warning', 'Lines 35 to 36, off-screen at first.'),
    ],
    questions: [],
};
const EXPECTED_LINES = [[2, 2], [4, 5], [35, 36]];

const PADS = [
    {name: 'Monaco', file: 'monaco.html', editor: 'monaco'},
    {name: 'CodeMirror 5', file: 'codemirror5.html', editor: 'cm5'},
    {name: 'CodeMirror 6', file: 'codemirror6.html', editor: 'cm6'},
    {name: 'CodeMirror 6.38 (cmView)', file: 'codemirror6.html?view=6.38.8', editor: 'cm6'},
];

// The marked line ranges in the page, [start, end] sorted, for marks whose class contains `className`.
function marksOf(page, editorKind, className) {
    return page.evaluate((editor, which) => {
        if (editor === 'monaco') {
            return window.monaco.editor.getModels()[0].getAllDecorations()
                .filter(d => String(d.options.className ?? '').includes(which))
                .map(d => [d.range.startLineNumber, d.range.endLineNumber])
                .sort((a, b) => a[0] - b[0]);
        }

        const ranges = lines => {
            const out = [];
            for (const n of [...new Set(lines)].sort((a, b) => a - b)) {
                if (out.length > 0 && out.at(-1)[1] === n - 1) {
                    out.at(-1)[1] = n;
                } else {
                    out.push([n, n]);
                }
            }

            return out;
        };

        if (editor === 'cm5') {
            const cm = document.querySelector('.CodeMirror').CodeMirror;
            const lines = [];
            for (let n = 0; n < cm.lineCount(); n++) {
                if (String(cm.lineInfo(n).bgClass ?? '').includes(which)) {
                    lines.push(n + 1);
                }
            }

            return ranges(lines);
        }

        // CodeMirror 6: which line(s) each overlay box covers, from the real layout of the lines it sits on.
        const content = document.querySelector('.cm-content');
        const view = content.cmTile?.view ?? content.cmView?.rootView?.view ?? content.cmView?.view;
        const lines = [];
        for (const box of document.querySelectorAll('.cm-scroller > .cic-overlay > div')) {
            if (!box.className.includes(which)) {
                continue;
            }

            const rect = box.getBoundingClientRect();
            for (let n = 1; n <= view.state.doc.lines; n++) {
                const block = view.lineBlockAt(view.state.doc.line(n).from);
                const top = block.top + view.documentTop;
                if (top >= rect.top - 0.5 && top + block.height <= rect.bottom + 0.5) {
                    lines.push(n);
                }
            }
        }

        return ranges(lines);
    }, editorKind, className);
}

async function rowFor(panel, label) {
    for (const row of await panel.$$('.issue[role="button"]')) {
        if (await row.evaluate(r => r.querySelector('.line')?.textContent ?? '') === label) {
            return row;
        }
    }

    throw new Error(`no issue row ${label}`);
}

async function waitFor(get, want, ms = 5000) {
    const until = Date.now() + ms;
    let got = await get();
    while (JSON.stringify(got) !== JSON.stringify(want) && Date.now() < until) {
        await sleep(100);
        got = await get();
    }

    return got;
}

execFileSync(process.execPath, ['build.mjs'], {stdio: 'inherit'});
// Headless Chromium cannot answer the permission prompt that Add raises, so the extension is loaded from a
// copy of dist/ whose manifest already holds http://127.0.0.1 (as if the interviewer had accepted the prompt
// once). Add still runs for real: the click, chrome.permissions.request, saving the origin and registering
// the content scripts for it; the manifest's own content scripts still match only rustpad.io.
const profile = mkdtempSync(path.join(tmpdir(), 'check-pads-'));
const dist = path.join(profile, 'extension');
cpSync(path.resolve('dist'), dist, {recursive: true});
const manifest = JSON.parse(readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('http://127.0.0.1/*');
writeFileSync(path.join(dist, 'manifest.json'), JSON.stringify(manifest));
const root = path.resolve('scripts/fixtures/pads');
const types = {'.html': 'text/html', '.js': 'text/javascript'};
const served = [];
const server = createServer((request, response) => {
    const {pathname} = new URL(request.url, 'http://127.0.0.1');
    served.push({t: Date.now(), path: pathname});
    const file = path.join(root, path.normalize(pathname));
    try {
        const body = readFileSync(file);
        response.writeHead(200, {'content-type': types[path.extname(file)] ?? 'application/octet-stream'});
        response.end(body);
    } catch {
        response.writeHead(404);
        response.end();
    }
});
await new Promise(r => {
    server.listen(0, '127.0.0.1', r);
});
const origin = `http://127.0.0.1:${server.address().port}`;
const mock = await startMockLlm({delayMs: 500, review: REVIEW});
let browser;
let fatal = null;
try {
    browser = await puppeteer.launch({
        executablePath: '/usr/bin/chromium', headless: 'new', pipe: true, enableExtensions: true, userDataDir: path.join(profile, 'browser'), defaultViewport: null, args: ['--no-sandbox'],
    });
    const id = await browser.installExtension(dist);
    await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${id}/`), {timeout: 15_000});
    const setup = await browser.newPage();
    await setup.goto(`chrome-extension://${id}/options.html`);
    await setup.evaluate(s => chrome.storage.local.set({settings: s}), {
        apiKeys: {[new URL(mock.baseUrl).origin]: 'mock-key'}, baseUrl: mock.baseUrl, model: 'mock-model', autoAnalyze: false, highlightInEditor: true,
    });
    await setup.reload();
    // A real click, so chrome.permissions.request has its user gesture.
    await setup.type('#originInput', origin);
    await setup.click('#addOrigin');
    await setup.waitForFunction(() => document.querySelector('#originMsg')?.textContent?.startsWith('Added'), {timeout: 10_000});
    check('Options adds the fixture origin', true, await setup.$eval('#originMsg', element => element.textContent));

    for (const pad of PADS) {
        const page = await browser.newPage();
        await page.setViewport({width: 1000, height: 500});
        await page.goto(`${origin}/${pad.file}`, {waitUntil: 'networkidle2', timeout: 60_000});
        await page.waitForFunction(() => window.fixture?.ready, {timeout: 30_000});
        const before = await page.evaluate(() => window.fixture.value());
        const tabId = await setup.evaluate(async url => {
            const tabs = await chrome.tabs.query({});
            return tabs.find(t => t.url === url)?.id;
        }, page.url());
        const panel = await browser.newPage();
        await panel.setViewport({width: 460, height: 900});
        await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
        await sleep(1500);
        const servedBefore = served.length;
        await panel.click('#analyze');
        await panel.waitForFunction(() => !document.querySelector('ol.progress') && document.querySelector('#score[data-score]'), {timeout: 30_000});
        check(`${pad.name}: the panel gets a review`, true, await panel.$eval('#score', element => element.dataset.score));

        const marks = await waitFor(() => marksOf(page, pad.editor, 'cic-line'), EXPECTED_LINES);
        check(`${pad.name}: highlights appear on the reviewed lines`, JSON.stringify(marks) === JSON.stringify(EXPECTED_LINES), JSON.stringify(marks));
        const style = await page.evaluate(() => Boolean(document.querySelector('#cic-highlight-style')));
        check(`${pad.name}: the highlight <style> is in the page`, style);

        const row45 = await rowFor(panel, 'L4–5');
        await row45.hover();
        const active = await waitFor(() => marksOf(page, pad.editor, 'cic-active'), [[4, 5]]);
        check(`${pad.name}: hovering the L4–5 row adds the active highlight`, JSON.stringify(active) === '[[4,5]]', JSON.stringify(active));
        await panel.mouse.move(5, 5);
        const cleared = await waitFor(() => marksOf(page, pad.editor, 'cic-active'), []);
        check(`${pad.name}: leaving the row clears it`, cleared.length === 0, JSON.stringify(cleared));

        const scrollBefore = await page.evaluate(() => window.fixture.scrollTop());
        const row3536 = await rowFor(panel, 'L35–36');
        await row3536.click();
        const scrollAfter = await waitFor(() => page.evaluate(() => window.fixture.scrollTop() > 0), true);
        check(`${pad.name}: clicking the L35–36 row scrolls the editor`, scrollBefore === 0 && scrollAfter, `${scrollBefore} -> ${await page.evaluate(() => window.fixture.scrollTop())}`);

        await sleep(500);
        const after = await page.evaluate(() => ({value: window.fixture.value(), changes: window.fixture.changes}));
        check(`${pad.name}: the editor's text is unchanged and it saw no change event`, after.value === before && after.changes === 0, `changes: ${after.changes}`);
        const toSite = served.slice(servedBefore);
        check(`${pad.name}: nothing was sent to the pad's site during review, hover and jump`, toSite.length === 0, toSite.map(s => s.path).join(', '));
        await page.screenshot({path: path.join(tmpdir(), `check-pads-${pad.editor}${pad.file.includes('view=') ? '-old' : ''}.png`)});
        await panel.close();
        await page.close();
    }
} catch (error) {
    fatal = error;
    console.error('FATAL', String(error?.message ?? error).slice(0, 500));
} finally {
    await browser?.close().catch(() => {});
    await mock.close();
    server.close();
    rmSync(profile, {recursive: true, force: true});
}

const failed = checks.filter(c => !c.ok);
console.log(`${checks.length - failed.length}/${checks.length} checks passed${fatal ? '; stopped early' : ''}`);
process.exit(!fatal && failed.length === 0 ? 0 : 1);
