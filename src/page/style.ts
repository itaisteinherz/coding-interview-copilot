// One <style> with the highlight colours. The highlights themselves are Monaco decorations, CodeMirror 5
// line classes (on the line's background element) or boxes in the CodeMirror 6 overlay (overlay.ts),
// all carrying the same `cic-line`/`cic-active` and kind classes.

import type {IssueKind} from '../shared/highlights.js';

export const styleId = 'cic-highlight-style';

/**
`ref`: a hovered range that is no issue (a question's line chip).
*/
export type ActiveKind = IssueKind | 'ref';

// Tints keep code readable; the bar in the line-number strip (Rustpad disables the glyph margin) and
// the overview-ruler mark use the solid colour. Severity reads red > amber > slate (a neutral info
// tint, so it isn't mistaken for a selection); purple is integrity.
const colours: Array<[name: IssueKind, rgb: string, tintRgb: string, alpha: number]> = [
    ['error', '220, 38, 38', '220, 38, 38', 0.14],
    ['warning', '217, 119, 6', '245, 158, 11', 0.16],
    ['info', '100, 116, 139', '100, 116, 139', 0.14],
    ['integrity', '147, 51, 234', '168, 85, 247', 0.16],
];
// On a dark editor the light tints all but vanish (about 1.1:1), so they get a stronger alpha.
const darkAlpha = 0.24;

export const solidColour = Object.fromEntries(colours.map(([name, rgb]) => [name, `rgb(${rgb})`])) as Record<IssueKind, string>;

// The line(s) of the panel row under the pointer or keyboard focus: a much stronger tint of the same
// colour, a solid bar along the code's left edge and a wider bar in the line-number strip. It sits on
// top of the issue's own tint. `ref` (a question's line chip, no severity) is blue.
const activeColours: Array<[name: ActiveKind, rgb: string, tintRgb: string]> = [
    ...colours.map(([name, rgb, tintRgb]) => [name, rgb, tintRgb] as [ActiveKind, string, string]),
    ['ref', '37, 99, 235', '59, 130, 246'],
];
const activeAlpha = 0.34;
const activeDarkAlpha = 0.5;
// On a dark editor the solid colours are too dim for the left-edge bar: mix them halfway to white.
const lighten = (rgb: string) => rgb.split(', ').map(c => Math.round((Number(c) + 255) / 2)).join(', ');

const css = [
    // 1px apart, so the bars of adjacent issues don't merge into one strip.
    '.cic-bar { width: 4px !important; margin-left: 3px; height: calc(100% - 2px) !important; margin-top: 1px; }',
    ...colours.flatMap(([name, rgb, tintRgb, alpha]) => [
        `.cic-line.cic-${name} { background-color: rgba(${tintRgb}, ${alpha}); }`,
        `.monaco-editor.vs-dark .cic-line.cic-${name} { background-color: rgba(${tintRgb}, ${darkAlpha}); }`,
        `.cic-bar.cic-${name} { background-color: rgb(${rgb}); }`,
    ]),
    '.cic-bar-active { width: 7px !important; margin-left: 1px; }',
    ...activeColours.flatMap(([name, rgb, tintRgb]) => [
        `.cic-active.cic-${name} { background-color: rgba(${tintRgb}, ${activeAlpha}); box-shadow: inset 3px 0 0 rgb(${rgb}); }`,
        `.monaco-editor.vs-dark .cic-active.cic-${name} { background-color: rgba(${tintRgb}, ${activeDarkAlpha}); box-shadow: inset 3px 0 0 rgb(${lighten(rgb)}); }`,
        `.cic-bar-active.cic-${name} { background-color: rgb(${rgb}); }`,
    ]),
    // The CodeMirror 6 overlay: behind the text in the scroller (its own stacking context), never in the way of the pointer.
    '.cic-overlay { position: absolute; top: 0; left: 0; right: 0; height: 0; z-index: -1; pointer-events: none; }',
    '.cic-overlay > div { position: absolute; right: 0; }',
].join('\n');

/**
Adds the highlight <style> to `doc.head` once, or brings an existing one up to date (one left by an
older build when the extension was updated with the pad open lacks newer rules).
*/
export function ensureStyle(doc: Document): void {
    const existing = doc.querySelector(`#${styleId}`);
    if (existing) {
        if (existing.textContent !== css) {
            existing.textContent = css;
        }

        return;
    }

    const style = doc.createElement('style');
    style.id = styleId;
    style.textContent = css;
    doc.head.append(style);
}
