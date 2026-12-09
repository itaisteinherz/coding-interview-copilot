// End-to-end privacy check against the real rustpad.io (needs network; not a CI step).
// One headless Chromium with the extension, two tabs on one fresh pad: the candidate types, the interviewer's tab is
// the one the extension marks. Proves: markings exist only in the interviewer's editor, and applying + revealing them
// sends nothing to Rustpad (no frames, no CursorData), leaves the selection and focus alone and never changes the pad text.
// Then hovers issue rows in the panel: the hovered row's lines get the stronger "active" marking on the interviewer only,
// without scrolling, frames, selection or focus changes, and it goes away when the pointer leaves.
// Prereqs: `npm run build`. Usage: node tests/e2e/check-privacy.mjs. Exit code 1 on any failed assertion.
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import {startMockLlm} from './mock-llm.mjs';

/* global chrome -- only referenced inside page.evaluate callbacks, which run in an extension page */

const dist = path.resolve('dist');
if (!existsSync(path.join(dist, 'manifest.json'))) {
    throw new Error('dist/ is missing: run `npm run build` first');
}

const SHOT_DIR = process.env.CHECK_SHOT_DIR ?? tmpdir();
const sleep = ms => new Promise(r => {
    setTimeout(r, ms);
});
const checks = [];
const check = (name, ok, detail = '') => {
    checks.push({name, ok: Boolean(ok), detail});
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const CODE = [
    'def two_sum(nums, target):',
    '    seen = {}',
    '    for i in range(len(nums)):',
    '        for j in range(i, len(nums)):',
    '            if nums[i] + nums[j] == target:',
    '                return [i, j]',
    '    return None',
    ...Array.from({length: 23}, (_, n) => `    filler_${n + 1} = ${n + 1}`),
];
const EDIT = '  # done'; // Typed onto line 6 while the review is running, so the issue on line 6 must be dropped.
const EXPECTED_AFTER = CODE.map((l, n) => (n === 5 ? l + EDIT : l)).join('\n');
const issue = (line, endLine, kind, message) => {
    const [severity, category] = kind;
    return {
        line, endLine, severity, category, message,
    };
};

const REVIEW = {
    score: 3,
    changeSummary: 'Wrote nested-loop two_sum implementation with unused map',
    summary: {
        overall: 'Mock review for the privacy check.', strengths: 'None yet.', weaknesses: 'Mock issues below.', complexity: 'O(n) time, O(1) space.',
    },
    issues: [
        issue(2, null, ['info', 'style'], 'Single line issue on line 2.'),
        issue(4, 5, ['error', 'bug'], 'Multi-line range, lines 4 to 5.'),
        issue(28, 29, ['warning', 'style'], 'Far-away range, lines 28 to 29: the jump target, off-screen at first.'),
        issue(6, null, ['warning', 'bug'], 'Line the candidate edits during the review; must be dropped.'),
        issue(7, null, ['info', 'style'], 'Single line issue on line 7.'),
    ],
    questions: [],
};
const EXPECTED_LINES = [[2, 2], [4, 5], [7, 7], [28, 29]];

const profile = mkdtempSync(path.join(tmpdir(), 'check-privacy-'));
let mock = null;
let browser = null;
const cleanup = async () => {
    await browser?.close().catch(() => {});
    await mock?.close().catch(() => {});
    rmSync(profile, {recursive: true, force: true});
};

for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
        void cleanup().finally(() => process.exit(130));
    });
}

// Issue markings (cic-line) by default; pass 'cic-' for every marking, the hovered-row one (cic-active) included.
const decorationsOf = (page, which = 'cic-line') => page.evaluate(w => {
    const m = window.monaco.editor.getModels()[0];
    return m.getAllDecorations()
        .filter(d => String(d.options.className ?? '').includes(w))
        .map(d => [d.range.startLineNumber, d.range.endLineNumber]);
}, which);
const activeOf = page => page.evaluate(() => window.monaco.editor.getModels()[0].getAllDecorations()
    .filter(d => String(d.options.className ?? '').includes('cic-active'))
    .map(d => ({lines: [d.range.startLineNumber, d.range.endLineNumber], className: d.options.className})));
const textOf = page => page.evaluate(() => window.monaco.editor.getModels()[0].getValue());
const hasTextFocus = page => page.evaluate(() => window.monaco.editor.getEditors()[0].hasTextFocus());
const hasHighlightStyle = page => page.evaluate(() => Boolean(document.querySelector('#cic-highlight-style')));
const selectionOf = page => page.evaluate(() => {
    const s = window.monaco.editor.getEditors()[0].getSelection();
    return [s.selectionStartLineNumber, s.selectionStartColumn, s.positionLineNumber, s.positionColumn];
});

const result = {};
let fatal = null;
try {
    mock = await startMockLlm({delayMs: 8000, review: REVIEW});
    browser = await puppeteer.launch({
        executablePath: process.env.CHROME_PATH ?? '/usr/bin/chromium',
        headless: 'new',
        pipe: true,
        enableExtensions: true,
        userDataDir: profile,
        defaultViewport: null,
        args: ['--no-sandbox'],
    });
    const id = await browser.installExtension(dist);
    await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${id}/`), {timeout: 15_000});

    const setup = await browser.newPage();
    await setup.goto(`chrome-extension://${id}/options.html`);
    await setup.evaluate(
        s => chrome.storage.local.set({settings: s}),
        {
            apiKeys: {[new URL(mock.baseUrl).origin]: 'mock-key'}, baseUrl: mock.baseUrl, model: 'mock-model', autoAnalyze: false, highlightInEditor: true,
        },
    );

    const pad = `https://rustpad.io/#cic-privacy-${Date.now()}`;
    const tabIds = async () => setup.evaluate(async url => {
        const tabs = await chrome.tabs.query({});
        return tabs.filter(t => t.url?.startsWith(url)).map(t => t.id);
    }, pad);
    const open = async height => {
        const p = await browser.newPage();
        await p.setViewport({width: 1100, height});
        await p.goto(pad, {waitUntil: 'networkidle2', timeout: 60_000});
        await p.waitForSelector('.monaco-editor', {timeout: 30_000});
        return p;
    };

    const candidate = await open(900);
    const before = new Set(await tabIds());
    const interviewer = await open(420); // Short viewport: line 28 is off-screen until the jump.
    const after = await tabIds();
    const interviewerTab = after.find(t => !before.has(t));
    check('found the interviewer tab id', Boolean(interviewerTab), String(interviewerTab));

    // Candidate types the code (its own edits; the interviewer tab never types).
    await candidate.bringToFront();
    await candidate.click('.monaco-editor .view-lines');
    const clearAutoIndent = async () => {
        for (let g = 0; g < 20; g++) {
            const col = await candidate.evaluate(() => window.monaco.editor.getEditors()[0].getPosition().column);
            if (col <= 1) {
                return;
            }

            await candidate.keyboard.press('Backspace');
        }
    };

    for (const [n, line] of CODE.entries()) {
        await candidate.keyboard.type(line, {delay: 25});
        if (!(n < CODE.length - 1)) {
            continue;
        }

        await candidate.keyboard.press('Escape');
        await candidate.keyboard.press('Enter');
        await clearAutoIndent();
    }

    await sleep(2500);
    const typed = CODE.join('\n');
    check('candidate model has the typed code', await textOf(candidate) === typed);
    await interviewer.bringToFront();
    await interviewer.waitForFunction(t => window.monaco.editor.getModels()[0].getValue() === t, {timeout: 15_000}, typed);
    check('interviewer received the candidate text', true);

    // Record the interviewer tab's outgoing WebSocket frames.
    const frames = [];
    const cdp = await interviewer.createCDPSession();
    await cdp.send('Network.enable');
    cdp.on('Network.webSocketFrameSent', event => {
        frames.push({t: Date.now(), data: String(event.response.payloadData).slice(0, 200)});
    });

    const panel = await browser.newPage();
    await panel.setViewport({width: 460, height: 900});
    await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${interviewerTab}`);
    await sleep(1500);
    await panel.evaluate(() => {
        const root = document.documentElement;
        root.dataset.phases = '[]';
        root.dataset.sawProgress = 'no';
        new MutationObserver(() => {
            const ol = document.querySelector('ol.progress');
            if (ol) {
                root.dataset.sawProgress = 'yes';
            }

            const current = ol?.querySelector('li.current')?.title; // Full step name; the visible label is the short one
            const phases = JSON.parse(root.dataset.phases);
            if (!current || phases.at(-1) === current) {
                return;
            }

            phases.push(current);
            root.dataset.phases = JSON.stringify(phases);
        }).observe(document.body, {
            subtree: true, childList: true, characterData: true, attributes: true,
        });
    });
    // The problem statement lives on the Setup tab; back to Review for the issue rows.
    await panel.click('[role=tab][data-tab=setup]');
    await panel.type('#problem', 'Return indices of two numbers adding to target.');
    await panel.click('[role=tab][data-tab=review]');
    await sleep(1500);

    // A non-default interviewer selection ("seen" on line 2) that apply + reveal must leave alone. Setting it sends
    // CursorData, so it happens before the settle period and the frame window.
    await interviewer.evaluate(() => window.monaco.editor.getEditors()[0].setSelection({
        startLineNumber: 2, startColumn: 5, endLineNumber: 2, endColumn: 9,
    }));
    await interviewer.evaluate(() => window.monaco.editor.getEditors()[0].setScrollTop(0)); // Local, before the frame window.
    await sleep(2000); // Let any Rustpad-own traffic settle before the window starts.
    const selBefore = await selectionOf(interviewer);
    const focusBefore = await hasTextFocus(interviewer);
    check('interviewer starts with a non-default selection', JSON.stringify(selBefore) === JSON.stringify([2, 5, 2, 9]), JSON.stringify(selBefore));
    const framesBeforeAnalyze = frames.length;
    await panel.click('#analyze');
    await panel.waitForSelector('ol.progress', {timeout: 10_000});

    // The candidate edits line 6 while the review is in flight.
    await candidate.bringToFront();
    await candidate.keyboard.down('Control');
    await candidate.keyboard.press('Home');
    await candidate.keyboard.up('Control');
    for (let i = 0; i < 5; i++) {
        await candidate.keyboard.press('ArrowDown');
    }

    await candidate.keyboard.press('End');
    await candidate.keyboard.type(EDIT, {delay: 40});
    await sleep(1000);

    // Wait for the interviewer's markings, remembering the last moment before they existed.
    let windowStart = Date.now();
    let applied = [];
    const deadline = Date.now() + 30_000;
    while (applied.length === 0 && Date.now() < deadline) {
        windowStart = Date.now();
        applied = await decorationsOf(interviewer);
        if (applied.length === 0) {
            await sleep(50);
        }
    }

    await panel.waitForFunction(() => !document.querySelector('ol.progress') && document.querySelector('#score[data-score]'), {timeout: 15_000});
    const progress = await panel.evaluate(() => ({
        phases: JSON.parse(document.documentElement.dataset.phases),
        sawProgress: document.documentElement.dataset.sawProgress === 'yes',
    }));
    check('(f) stepper appeared, reached "Checking result", then cleared', progress.sawProgress && progress.phases.includes('Checking result'), progress.phases.join(' > '));

    // Reveal: click the multi-line issue row in the pinned panel.
    const viewState = () => interviewer.evaluate(() => {
        const ed = window.monaco.editor.getEditors()[0];
        return {top: ed.getScrollTop(), visible: ed.getVisibleRanges().map(r => [r.startLineNumber, r.endLineNumber])};
    });
    await interviewer.evaluate(() => window.monaco.editor.getEditors()[0].setScrollTop(0));
    await sleep(500);
    const scrollBefore = await viewState();
    check('line 28 is off-screen before the jump', scrollBefore.visible.every(([a, b]) => b < 28 || a > 29), JSON.stringify(scrollBefore));
    await panel.bringToFront();
    const rows = await panel.$$('.issue[role="button"]');
    let hasClicked = false;
    for (const row of rows) {
        const label = await row.evaluate(r => r.querySelector('.line')?.textContent ?? '');
        if (!label.includes('L28')) {
            continue;
        }

        await row.click();
        hasClicked = true;
    }

    await interviewer.bringToFront();
    check('markings appeared on the interviewer', applied.length > 0, `${applied.length} decorations`);
    check('clicked the L28-29 issue row', hasClicked, `${rows.length} clickable rows`);
    await sleep(2000);
    const windowEnd = Date.now();

    const inWindow = frames.filter(f => f.t >= windowStart && f.t <= windowEnd);
    const decos = await decorationsOf(interviewer);
    const sortKey = ([a, b]) => (a * 1000) + b;
    const sorted = [...decos].sort((a, b) => sortKey(a) - sortKey(b));
    check('(a) interviewer decorations are on the mapped lines (edited line 6 dropped)', JSON.stringify(sorted) === JSON.stringify(EXPECTED_LINES), JSON.stringify(sorted));
    check('(a) line 6 (edited during the review) has no marking', sorted.every(([a, b]) => a > 6 || b < 6));

    await candidate.bringToFront();
    const candDecos = await decorationsOf(candidate, 'cic-');
    const candDom = await candidate.evaluate(() => ({
        marks: document.querySelectorAll('.cic-line, .cic-bar, .cic-active, .cic-bar-active').length,
        style: Boolean(document.querySelector('#cic-highlight-style')),
    }));
    check('(b) candidate model has no cic- decorations', candDecos.length === 0, JSON.stringify(candDecos));
    check('(b) candidate DOM has no .cic-line/.cic-bar', candDom.marks === 0, JSON.stringify(candDom));
    check('(b) candidate has no #cic-highlight-style', !candDom.style);
    const interviewerStyle = await hasHighlightStyle(interviewer);
    check('interviewer has the #cic-highlight-style element', interviewerStyle);

    check('(c) no frames at all sent between highlights applied and after reveal', inWindow.length === 0, `${inWindow.length} frames in ${windowEnd - windowStart} ms`);
    check('(c) no CursorData frame in the window', inWindow.every(f => !f.data.includes('CursorData')));
    const selAfter = await selectionOf(interviewer);
    check('(d) interviewer selection unchanged by apply + reveal', JSON.stringify(selBefore) === JSON.stringify(selAfter), `${JSON.stringify(selBefore)} -> ${JSON.stringify(selAfter)}`);
    const focusAfter = await hasTextFocus(interviewer);
    check('(d) interviewer editor focus unchanged and not focused by apply + reveal', !focusAfter && focusAfter === focusBefore, `${focusBefore} -> ${focusAfter}`);
    const scrollAfter = await viewState();
    check('reveal scrolled the interviewer to the issue', scrollAfter.top !== scrollBefore.top && scrollAfter.visible.some(([a, b]) => a <= 28 && b >= 29), JSON.stringify(scrollAfter));
    const textA = await textOf(interviewer);
    const textB = await textOf(candidate);
    check('(e) pad text is exactly what the candidate typed, on both tabs', textA === EXPECTED_AFTER && textB === EXPECTED_AFTER);

    // Hover: the pointer over an issue row highlights its lines (stronger, own decoration) without scrolling or sending anything.
    const rowFor = async label => {
        for (const row of await panel.$$('.issue[role="button"]')) {
            if (await row.evaluate(r => r.querySelector('.line')?.textContent ?? '') === label) {
                return row;
            }
        }

        throw new Error(`no issue row ${label}`);
    };

    const waitActive = async want => {
        const until = Date.now() + 5000;
        let got = await activeOf(interviewer);
        while (JSON.stringify(got.map(a => a.lines)) !== JSON.stringify(want) && Date.now() < until) {
            await sleep(50);
            got = await activeOf(interviewer);
        }

        return got;
    };

    const sortedIssues = async () => [...await decorationsOf(interviewer)].sort((a, b) => sortKey(a) - sortKey(b));
    await panel.bringToFront();
    await panel.mouse.move(5, 5); // Off every row (the click above left the pointer on the L28 row)
    await waitActive([]);
    const hoverFrom = Date.now();
    const scrollBeforeHover = await viewState();
    const row45 = await rowFor('L4–5');
    await row45.hover();
    const active45 = await waitActive([[4, 5]]);
    check('(h) hovering the L4–5 row marks lines 4–5 as active, in the error colour', active45.length === 1 && active45[0].className === 'cic-active cic-error', JSON.stringify(active45));
    const scrollAfterHover = await viewState();
    check('(h) hover does not scroll the interviewer', scrollAfterHover.top === scrollBeforeHover.top, `${scrollBeforeHover.top} -> ${scrollAfterHover.top}`);
    check('(h) issue markings unchanged while hovering', JSON.stringify(await sortedIssues()) === JSON.stringify(EXPECTED_LINES));
    const row2 = await rowFor('L2');
    await row2.hover();
    const active2 = await waitActive([[2, 2]]);
    check('(h) moving to the L2 row moves the active marking (one at a time)', active2.length === 1 && active2[0].className === 'cic-active cic-info', JSON.stringify(active2));
    await panel.mouse.move(5, 5);
    const cleared = await waitActive([]);
    check('(h) leaving the rows clears the active marking', cleared.length === 0, JSON.stringify(cleared));
    await sleep(1500);
    const hoverTo = Date.now();
    const hoverFrames = frames.filter(f => f.t >= hoverFrom && f.t <= hoverTo);
    check('(h) no frames sent while hovering rows', hoverFrames.length === 0, `${hoverFrames.length} frames in ${hoverTo - hoverFrom} ms`);
    const selAfterHover = await selectionOf(interviewer);
    check('(h) interviewer selection unchanged by hover', JSON.stringify(selAfterHover) === JSON.stringify(selBefore), JSON.stringify(selAfterHover));
    check('(h) interviewer editor not focused by hover', !await hasTextFocus(interviewer));
    check('(h) pad text unchanged by hover', await textOf(interviewer) === EXPECTED_AFTER);

    // Hover again for the candidate-side check and the screenshots: top of the file, L2 (info) hovered, L7 (info) not.
    await interviewer.evaluate(() => window.monaco.editor.getEditors()[0].setScrollTop(0));
    await panel.bringToFront();
    await row2.hover();
    await waitActive([[2, 2]]);
    const candHover = await candidate.evaluate(() => ({
        decorations: window.monaco.editor.getModels()[0].getAllDecorations().filter(d => String(d.options.className ?? '').includes('cic-')).length,
        marks: document.querySelectorAll('.cic-active, .cic-bar-active, .cic-line, .cic-bar').length,
        style: Boolean(document.querySelector('#cic-highlight-style')),
    }));
    check('(h) candidate has no markings, active or not, while the interviewer hovers', candHover.decorations === 0 && candHover.marks === 0 && !candHover.style, JSON.stringify(candHover));
    await interviewer.bringToFront();
    await sleep(500);
    const activeInDom = await interviewer.evaluate(() => document.querySelectorAll('.view-overlays .cic-active').length);
    check('(h) interviewer DOM shows the active line', activeInDom > 0, `${activeInDom} .cic-active`);
    await interviewer.screenshot({path: path.join(SHOT_DIR, 'hover-light.png')});
    await interviewer.evaluate(() => window.monaco.editor.setTheme('vs-dark')); // Local theme switch, for the dark screenshot
    await sleep(500);
    await interviewer.screenshot({path: path.join(SHOT_DIR, 'hover-dark.png')});
    await interviewer.evaluate(() => window.monaco.editor.setTheme('vs'));
    await panel.bringToFront();
    await panel.mouse.move(5, 5);
    await waitActive([]);

    // Control (after the window): moving the interviewer's cursor must be broadcast, proving the recorder can see frames.
    const controlFrom = frames.length;
    await interviewer.evaluate(() => window.monaco.editor.getEditors()[0].setPosition({lineNumber: 1, column: 1}));
    await sleep(1500);
    const control = frames.slice(controlFrom);
    check('(control) the recorder sees a CursorData frame when the cursor moves', control.some(f => f.data.includes('CursorData')), `${control.length} frames`);

    await interviewer.bringToFront();
    await interviewer.screenshot({path: path.join(SHOT_DIR, 'highlights-e2e.png')});
    await candidate.bringToFront();
    await candidate.screenshot({path: path.join(SHOT_DIR, 'candidate-e2e.png')});

    Object.assign(result, {
        pad,
        phases: progress.phases,
        interviewerDecorations: sorted,
        candidateDecorations: candDecos,
        candidateDom: candDom,
        interviewerHasStyle: interviewerStyle,
        controlFrames: control.length,
        framesTotal: frames.length,
        framesSinceAnalyzeStarted: frames.length - framesBeforeAnalyze,
        framesInWindow: inWindow.length,
        windowMs: windowEnd - windowStart,
        sampleFrames: frames.slice(-5).map(f => f.data.slice(0, 80)),
        selection: {before: selBefore, after: selAfter},
        textFocus: {before: focusBefore, after: focusAfter},
        scrollTop: {before: scrollBefore, after: scrollAfter},
    });
} catch (error) {
    fatal = error;
    console.error('FATAL', String(error?.message ?? error).slice(0, 500));
} finally {
    await cleanup();
}

const failed = checks.filter(c => !c.ok);
console.log(JSON.stringify({
    ok: !fatal && failed.length === 0, failed: failed.map(c => c.name), fatal: fatal ? String(fatal.message) : null, ...result,
}, null, 2));
process.exit(!fatal && failed.length === 0 ? 0 : 1);
