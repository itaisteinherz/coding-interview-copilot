import {describe, expect, it} from 'vitest';
import {parseGitLog, renderChangelog} from '../scripts/changelog.js';

const repoUrl = 'https://github.com/o/r';

describe('renderChangelog', () => {
    it('groups commits by type, shows scopes and links shas', () => {
        const notes = renderChangelog([
            {sha: 'a'.repeat(40), subject: 'feat(panel): compact usage line'},
            {sha: 'b'.repeat(40), subject: 'fix: keep issue lines inside the code'},
            {sha: 'c'.repeat(40), subject: 'docs: re-record demo GIF'},
            {sha: 'd'.repeat(40), subject: 'ci: add release workflow'},
            {sha: 'e'.repeat(40), subject: 'Tweak things'},
        ], {tag: 'v0.2.0', previousTag: 'v0.1.0', repoUrl});

        expect(notes).toContain(`### Features\n\n- **panel:** compact usage line ([aaaaaaa](${repoUrl}/commit/${'a'.repeat(40)}))`);
        expect(notes).toContain('### Fixes\n\n- keep issue lines inside the code');
        expect(notes).toContain('### Documentation\n\n- re-record demo GIF');
        expect(notes).toContain('### Maintenance\n\n- add release workflow');
        expect(notes).toContain('### Other\n\n- Tweak things');
        expect(notes.indexOf('### Features')).toBeLessThan(notes.indexOf('### Fixes'));
        expect(notes).toContain(`**Full changelog:** ${repoUrl}/compare/v0.1.0...v0.2.0`);
    });

    it('lists breaking changes first, from "!" or a BREAKING CHANGE footer', () => {
        const notes = renderChangelog([
            {sha: '1'.repeat(40), subject: 'feat!: drop the legacy key'},
            {sha: '2'.repeat(40), subject: 'refactor: new settings', body: 'BREAKING CHANGE: settings reset'},
            {sha: '3'.repeat(40), subject: 'fix: small'},
        ], {tag: 'v1.0.0'});

        expect(notes.startsWith('### ⚠ Breaking changes\n\n- drop the legacy key (1111111)\n- new settings (2222222)\n')).toBe(true);
        expect(notes).not.toContain('Full changelog');
    });

    it('skips merge commits and handles an empty range', () => {
        expect(renderChangelog([{sha: 'f'.repeat(40), subject: 'Merge pull request #1 from o/feat'}], {tag: 'v0.1.1'}))
            .toBe('No changes.\n');
    });
});

describe('parseGitLog', () => {
    it('splits records and fields, including multi-line bodies', () => {
        const raw = 'abc\u{1F}feat: x\u{1F}line 1\nline 2\n\u{1E}\ndef\u{1F}fix: y\u{1F}\u{1E}\n';
        expect(parseGitLog(raw)).toEqual([
            {sha: 'abc', subject: 'feat: x', body: 'line 1\nline 2'},
            {sha: 'def', subject: 'fix: y', body: ''},
        ]);
    });
});
