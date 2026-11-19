// The only DOM the extension adds to the pad: one <style> with the highlight colours.
// The decorations themselves go through Monaco's decorations API (see bridge.ts).

export const styleId = 'cic-highlight-style';

// Light tints keep code readable on Rustpad's light and dark themes; the bar in the
// line-number strip (Rustpad disables the glyph margin) uses the solid colour.
const colours: Array<[name: string, solid: string, tint: string]> = [
    ['error', 'rgb(220, 38, 38)', 'rgba(220, 38, 38, 0.14)'],
    ['warning', 'rgb(217, 119, 6)', 'rgba(245, 158, 11, 0.16)'],
    ['info', 'rgb(37, 99, 235)', 'rgba(59, 130, 246, 0.14)'],
    ['integrity', 'rgb(147, 51, 234)', 'rgba(168, 85, 247, 0.16)'],
];

const css = [
    '.cic-bar { width: 4px !important; margin-left: 3px; }',
    ...colours.flatMap(([name, solid, tint]) => [
        `.cic-line.cic-${name} { background-color: ${tint}; }`,
        `.cic-bar.cic-${name} { background-color: ${solid}; }`,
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
