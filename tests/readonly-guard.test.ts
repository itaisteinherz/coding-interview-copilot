import {
    existsSync,
    readdirSync,
    readFileSync,
    statSync,
} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

// The safety rule: never change the pad's text, the cursor, selection or focus, or the editor's
// options, and never cause traffic to the pad's site; only add decorations (Monaco's decorations API,
// CodeMirror 5 line classes), one <style> (src/page/style.ts) and the CodeMirror 6 highlight layer
// inside the editor's scroller, never inside its content DOM (src/page/overlay.ts).
const NAMES = [
    'setValue|applyEdits|pushEditOperations|executeEdits|pushUndoStop|pushStackElement|setModel|setModelLanguage|setEOL|pushEOL',
    'undo|redo|trigger|executeCommand|getAction|run|setSelections?|setPosition|focus|updateOptions|send|click',
    // CodeMirror 5 and 6 (execCommand is caught anywhere, below)
    'dispatch|replaceRange|replaceSelection|setCursor|setOption|operation',
].join('|');
// Network: anything that could talk to Rustpad (or anywhere) from the page or content script.
const NETWORK = String.raw`(?<![\w$])fetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon`;
const FORBIDDEN: RegExp[] = [
    new RegExp(String.raw`\.(?:${NAMES})\s*\(`, 'u'),
    /dispatchEvent|execCommand|appendChild|insertBefore|innerHTML\s*=|outerHTML\s*=|insertAdjacent|replaceChildren|\.prepend\(/u,
    new RegExp(NETWORK, 'u'),
    // Bracket access, e.g. m["setValue"](...) or window["fetch"](...)
    new RegExp(`\\[\\s*["'\`](?:${NAMES}|fetch)["'\`]\\s*\\]`, 'u'),
];
// Writes to page nodes: forbidden unless a file is allowed one below. CodeMirror 6 reads changes to its
// content DOM back into the document, so any of these on the wrong node could edit the candidate's code.
const DOM_WRITES: Record<string, RegExp> = {
    append: /\.append\(/u,
    textContent: /textContent\s*=(?!=)/u,
    nodeValue: /nodeValue\s*=(?!=)/u,
    removeChild: /removeChild/u,
    replaceChild: /replaceChild(?!ren)/u,
    remove: /\.remove\(/u,
    replaceWith: /replaceWith/u,
    before: /\.before\(/u,
    after: /\.after\(/u,
    setAttribute: /setAttribute/u,
};
const STYLE_FILE = join('src', 'page', 'style.ts');
const OVERLAY_FILE = join('src', 'page', 'overlay.ts');
const CODEMIRROR_FILE = join('src', 'page', 'codemirror.ts');
// The only DOM writes allowed, per file, all on elements the extension created itself (checked below).
const ALLOWED: Record<string, string[]> = {
    // Its one <style>: appended to the head, its CSS text set or brought up to date.
    [STYLE_FILE]: ['append', 'textContent'],
    // The CodeMirror 6 highlight layer: appended to the scroller, its boxes replaced, removed when empty.
    [OVERLAY_FILE]: ['append', 'remove'],
};

/**
 Blank out comments, keeping newlines so line numbers stay correct. String
 literals ('...', "...", `...`) are skipped when looking for comment starts,
 so `//` or `/*` inside a string does not hide code. String contents are kept
 (the bracket-access pattern needs them).
 Limits: template-literal `${...}` nesting is not parsed (a backtick inside an
 interpolation can desync it); regex literals containing quotes or `//` can
 confuse it.
 */
function stripComments(src: string): string {
    let out = '';
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        const n = src[i + 1];
        if (['\'', '"', '`'].includes(c)) {
            let j = i + 1;
            // eslint-disable-next-line no-unmodified-loop-condition -- `c` is the loop-invariant quote; `j` advances
            while (j < src.length && src[j] !== c && (c === '`' || src[j] !== '\n')) {
                j += src[j] === '\\' ? 2 : 1;
            }

            out += src.slice(i, j + 1);
            i = j + 1;
        } else if (c === '/' && n === '/') {
            while (i < src.length && src[i] !== '\n') {
                i++;
            }
        } else if (c === '/' && n === '*') {
            const end = src.indexOf('*/', i + 2);
            const stop = end === -1 ? src.length : end + 2;
            // eslint-disable-next-line require-unicode-regexp -- with `u`, an astral character would blank to one space instead of two
            out += src.slice(i, stop).replaceAll(/[^\n]/g, ' ');
            i = stop;
        } else {
            out += c;
            i++;
        }
    }

    return out;
}

/**
 Report forbidden calls, one hit per match with its 1-based line. Runs over the
 whole comment-stripped text, so a call split across lines (`.setValue\n(`) is
 caught. Remaining limits: computed names (`m[name](...)`, `const f = "setValue";
 m[f]()`), aliasing (`const {setValue} = m`), and anything built dynamically.
 */
function scan(src: string, {allow = []}: {allow?: string[]} = {}): Array<{line: number; text: string}> {
    const code = stripComments(src);
    const hits: Array<{line: number; text: string}> = [];
    const writes = Object.entries(DOM_WRITES).filter(([name]) => !allow.includes(name)).map(([, re]) => re);
    for (const re of [...FORBIDDEN, ...writes]) {
        const g = new RegExp(re.source, 'gu');
        for (const m of code.matchAll(g)) {
            const line = code.slice(0, m.index).split('\n').length;
            hits.push({line, text: code.split('\n')[line - 1].trim()});
        }
    }

    return hits;
}

/**
What `.<method>(` is called on, e.g. `doc.head` for `doc.head.append(style)` (`layer?` for `layer?.remove()`).
*/
function targetsOf(code: string, method: string): string[] {
    return [...code.matchAll(new RegExp(String.raw`(?<![\w.?])(?<target>[\w.?]+?)\.${method}\(`, 'gu'))].map(m => m.groups!.target);
}

function walk(dir: string): string[] {
    return readdirSync(dir).flatMap(name => {
        const p = join(dir, name);
        return statSync(p).isDirectory() ? walk(p) : [p];
    });
}

describe('read-only guard', () => {
    it('scanner detects a mutating call (self-test)', () => {
        expect(scan('m.setValue(\'x\')').length).toBe(1);
        expect(scan('// m.setValue(\'x\')\n/* el.appendChild(x) */').length).toBe(0);
    });

    it('scanner is string-aware and catches bracket and split calls', () => {
        expect(scan('const u = "https://x"; m.setValue(1)').length).toBe(1);
        expect(scan('const u = "/*"; m.setValue(1) /* c */').length).toBe(1);
        expect(scan('m["setValue"](1)').length).toBe(1);
        expect(scan('m.setValue\n(1)')).toEqual([{line: 1, text: 'm.setValue'}]);
        expect(scan('const u = "https://x"; // m.setValue(1)').length).toBe(0);
    });

    it('forbids every cursor, selection, focus, option, model and text call', () => {
        const names = [
            'setValue',
            'executeEdits',
            'pushEditOperations',
            'applyEdits',
            'pushUndoStop',
            'setSelection',
            'setSelections',
            'setPosition',
            'focus',
            'trigger',
            'updateOptions',
            'setModel',
            'executeCommand',
            'getAction',
            'run',
            'setModelLanguage',
            'setEOL',
            'pushEOL',
            'undo',
            'redo',
            'pushStackElement',
            'dispatch',
            'replaceRange',
            'replaceSelection',
            'setCursor',
            'setOption',
            'operation',
        ];
        for (const name of names) {
            expect(scan(`ed.${name}(x)`), name).toHaveLength(1);
            expect(scan(`ed["${name}"](x)`), name).toHaveLength(1);
        }

        for (const code of [
            'el.dispatchEvent(e)',
            'document.execCommand("x")',
            'cm.execCommand("goDocEnd")',
            'el.innerHTML = s',
            'el.outerHTML = s',
            'el.insertAdjacentHTML("beforeend", s)',
            'el.replaceChildren(a)',
            'p.insertBefore(a, b)',
            'p.appendChild(a)',
            'p.prepend(a)',
            'p.append(a)',
            'view.contentDOM.textContent = ""',
            'node.nodeValue = "x"',
            'p.removeChild(a)',
            'p.replaceChild(a, b)',
            'el.remove()',
            'el.replaceWith(a)',
            'el.before(a)',
            'el.after(a)',
            'el.setAttribute("contenteditable", "false")',
        ]) {
            expect(scan(code), code).toHaveLength(1);
        }
    });

    it('forbids chained editor actions', () => {
        expect(scan('ed.getAction("editor.action.formatDocument")?.run()')).toHaveLength(2);
        expect(scan('ed.getAction(id).run()')).toHaveLength(2);
    });

    it('forbids network traffic and synthetic clicks', () => {
        for (const code of [
            'fetch(url)',
            'await fetch (url)',
            'window.fetch(url)',
            'new XMLHttpRequest()',
            'new WebSocket(u)',
            'navigator.sendBeacon(u, d)',
            'button.click()',
            'el["click"]()',
        ]) {
            expect(scan(code), code).toHaveLength(1);
        }

        // Not network: names that merely contain the words.
        expect(scan('const prefetch = 1; refetchCount++; onClick(x); el.addEventListener("click", f);')).toEqual([]);
    });

    it('allows the decoration and reveal calls', () => {
        const code = [
            'const c = ed.createDecorationsCollection();',
            'ed.deltaDecorations([], []);',
            'c.set(decorations);',
            'c.clear();',
            'ed.revealLinesInCenterIfOutsideViewport(1, 2);',
            'ed.revealLinesInCenter(1, 2);',
            'cm.addLineClass(0, "background", c);',
            'cm.removeLineClass(h, "background", c);',
            'cm.scrollIntoView({from, to}, 40);',
            'view.lineBlockAt(view.state.doc.line(2).from);',
        ].join('\n');
        expect(scan(code)).toEqual([]);
    });

    it('allows a DOM write only when asked, and still reads text and compares it', () => {
        expect(scan('doc.head.append(style)', {allow: ['append']})).toEqual([]);
        expect(scan('doc.head.append(style)')).toHaveLength(1);
        expect(scan('layer.remove(); style.textContent = css', {allow: ['remove']})).toHaveLength(1);
        expect(scan('const t = el.textContent; if (el.textContent !== css || el.textContent === t) {}')).toEqual([]);
    });

    it('src/page/style.ts creates only a <style> and appends it to the head', () => {
        const code = stripComments(readFileSync(STYLE_FILE, 'utf8'));
        expect(code.match(/createElement\(/gu)).toEqual(['createElement(']);
        expect(code).toContain('createElement(\'style\')');
        expect(code.match(/\.append\(/gu)).toHaveLength(1);
        expect(code).toMatch(/\.head\.append\(style\)/u);
    });

    it('src/page/overlay.ts creates only <div>s and appends them only to the scroller or its own layer', () => {
        const code = stripComments(readFileSync(OVERLAY_FILE, 'utf8'));
        expect(code).not.toContain('contentDOM');
        expect(new Set(code.match(/createElement\([^)]*\)/gu))).toEqual(new Set(['createElement(\'div\')']));
        expect(new Set(targetsOf(code, 'append'))).toEqual(new Set(['scroller', 'layer']));
        // Removes only its own layer and the layer's boxes.
        expect(new Set(targetsOf(code, 'remove'))).toEqual(new Set(['layer?', 'layer.lastElementChild']));
    });

    it('the overlay is only ever made on a CodeMirror 6 scroller', () => {
        const calls = walk('src/page').flatMap(f => [...stripComments(readFileSync(f, 'utf8')).matchAll(/(?<!function )makeOverlay\((?<args>[^)]*)\)/gu)]
            .map(m => m.groups!.args));
        expect(calls.length).toBeGreaterThan(0);
        expect(new Set(calls)).toEqual(new Set(['view.scrollDOM']));
    });

    it('src/page/codemirror.ts only reads the CodeMirror 6 content DOM (language, left edge) and observes it', () => {
        const code = stripComments(readFileSync(CODEMIRROR_FILE, 'utf8'));
        const all = code.match(/contentDOM/gu) ?? [];
        const allowed = [
            /readonly contentDOM: \{/gu, // The narrow type itself
            /contentDOM\??\.(?:dataset|offsetLeft)\b(?![\w.]*\s*=(?!=))/gu,
            /observe\(view\.contentDOM\b/gu,
        ].flatMap(re => code.match(re) ?? []);
        expect(all.length).toBeGreaterThan(0);
        expect(allowed).toHaveLength(all.length);
    });

    it('scans the CodeMirror adapters and the overlay with the rest of the page world', () => {
        expect(walk('src/page')).toEqual(expect.arrayContaining([join('src', 'page', 'codemirror.ts'), OVERLAY_FILE]));
    });

    for (const dir of ['src/page', 'src/content']) {
        it(`${dir} contains no editor/DOM mutation calls`, () => {
            expect(walk(dir).length).toBeGreaterThan(0);
            const offenders = walk(dir).flatMap(f =>
                scan(readFileSync(f, 'utf8'), {allow: ALLOWED[f]}).map(h => `${f}:${h.line}: ${h.text}`),
            );
            expect(offenders).toEqual([]);
        });
    }

    // The built bundles also contain everything the sources import (e.g. src/shared/once.ts).
    for (const bundle of ['dist/src/page/bridge.js', 'dist/src/content/relay.js']) {
        it(`${bundle} (built bundle) contains no editor/DOM mutation calls`, ctx => {
            if (!existsSync(bundle)) {
                console.warn(`read-only guard: ${bundle} not built; run \`npm run build\` to scan the bundle too`);
                return ctx.skip();
            }

            const src = readFileSync(bundle, 'utf8');
            const isBridge = bundle.endsWith('bridge.js');
            expect(scan(src, {allow: isBridge ? [...ALLOWED[STYLE_FILE], ...ALLOWED[OVERLAY_FILE]] : []}).map(h => `${bundle}:${h.line}: ${h.text}`)).toEqual([]);
            if (!isBridge) {
                return;
            }

            // The bridge bundle inlines style.ts and overlay.ts: its `.append(` calls put the <style> on the head
            // and the highlight layer in the CodeMirror 6 scroller, never in the content DOM.
            const code = stripComments(src);
            expect(targetsOf(code, 'append').sort()).toEqual(['doc.head', 'layer', 'scroller']);
            expect(code).toContain('.head.append(style)');
            expect(code).not.toMatch(/contentDOM\)?\.append/u);
            expect(targetsOf(code, 'remove').sort()).toEqual(['layer.lastElementChild', 'layer?']);
            expect([...code.matchAll(/(?<![\w.])(?<target>[\w.]+)\.textContent\s*=(?!=)/gu)].map(m => m.groups!.target).sort()).toEqual(['existing', 'style']);
            expect(new Set(code.match(/createElement\([^)]*\)/gu))).toEqual(new Set(['createElement("style")', 'createElement("div")']));
        });
    }
});
