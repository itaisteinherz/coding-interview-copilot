import {
    existsSync,
    readdirSync,
    readFileSync,
    statSync,
} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

const NAMES = 'setValue|applyEdits|pushEditOperations|executeEdits|setModel|trigger|setSelection|setPosition|focus|send';
const FORBIDDEN: RegExp[] = [
    new RegExp(String.raw`\.(?:${NAMES})\s*\(`, 'u'),
    /dispatchEvent|execCommand|appendChild|insertBefore|innerHTML\s*=|\.append\(|\.prepend\(/u,
    // Bracket access, e.g. m["setValue"](...)
    new RegExp(`\\[\\s*["'\`](?:${NAMES})["'\`]\\s*\\]`, 'u'),
];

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
function scan(src: string): Array<{line: number; text: string}> {
    const code = stripComments(src);
    const hits: Array<{line: number; text: string}> = [];
    for (const re of FORBIDDEN) {
        const g = new RegExp(re.source, 'gu');
        for (const m of code.matchAll(g)) {
            const line = code.slice(0, m.index).split('\n').length;
            hits.push({line, text: code.split('\n')[line - 1].trim()});
        }
    }

    return hits;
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

    for (const dir of ['src/page', 'src/content']) {
        it(`${dir} contains no editor/DOM mutation calls`, () => {
            expect(walk(dir).length).toBeGreaterThan(0);
            const offenders = walk(dir).flatMap(f =>
                scan(readFileSync(f, 'utf8')).map(h => `${f}:${h.line}: ${h.text}`),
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

            expect(scan(readFileSync(bundle, 'utf8')).map(h => `${bundle}:${h.line}: ${h.text}`)).toEqual([]);
        });
    }
});
