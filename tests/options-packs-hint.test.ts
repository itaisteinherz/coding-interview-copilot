import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

describe('Options question packs hint', () => {
    it('calls the Scoring section scoring guidelines, not a rubric', () => {
        const html = readFileSync('static/options.html', 'utf8');
        const hint = /<h2>Question packs<\/h2>\s*<p class="hint">(?<text>[\s\S]*?)<\/p>/u.exec(html)?.groups?.text ?? '';
        expect(hint).toContain('scoring guidelines');
        expect(hint).not.toMatch(/rubric/iu);
    });
});
