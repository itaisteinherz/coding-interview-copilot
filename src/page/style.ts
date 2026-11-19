// The only DOM the extension adds to the pad: one <style> with the highlight colours.
// The decorations themselves go through Monaco's decorations API (see bridge.ts).

export const styleId = 'cic-highlight-style';

type Kind = 'error' | 'warning' | 'info' | 'integrity';

// Tints keep code readable; the bar in the line-number strip (Rustpad disables the glyph margin) and
// the overview-ruler mark use the solid colour. Severity reads red > amber > slate (a neutral info
// tint, so it isn't mistaken for a selection); purple is integrity.
const colours: Array<[name: Kind, rgb: string, tintRgb: string, alpha: number]> = [
    ['error', '220, 38, 38', '220, 38, 38', 0.14],
    ['warning', '217, 119, 6', '245, 158, 11', 0.16],
    ['info', '100, 116, 139', '100, 116, 139', 0.14],
    ['integrity', '147, 51, 234', '168, 85, 247', 0.16],
];
// On a dark editor the light tints all but vanish (about 1.1:1), so they get a stronger alpha.
const darkAlpha = 0.24;

export const solidColour = Object.fromEntries(colours.map(([name, rgb]) => [name, `rgb(${rgb})`])) as Record<Kind, string>;

const css = [
    // 1px apart, so the bars of adjacent issues don't merge into one strip.
    '.cic-bar { width: 4px !important; margin-left: 3px; height: calc(100% - 2px) !important; margin-top: 1px; }',
    ...colours.flatMap(([name, rgb, tintRgb, alpha]) => [
        `.cic-line.cic-${name} { background-color: rgba(${tintRgb}, ${alpha}); }`,
        `.monaco-editor.vs-dark .cic-line.cic-${name} { background-color: rgba(${tintRgb}, ${darkAlpha}); }`,
        `.cic-bar.cic-${name} { background-color: rgb(${rgb}); }`,
    ]),
].join('\n');

/**
Adds the highlight <style> to `doc.head`, once (no-op if it is already there).
*/
export function ensureStyle(doc: Document): void {
    if (doc.querySelector(`#${styleId}`)) {
        return;
    }

    const style = doc.createElement('style');
    style.id = styleId;
    style.textContent = css;
    doc.head.append(style);
}
