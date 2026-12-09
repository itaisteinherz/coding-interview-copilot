import {readFileSync} from 'node:fs';
import {
    beforeEach,
    describe,
    expect,
    it,
} from 'vitest';
import {
    MAX_FILE_CHARS,
    MAX_PACK_CHARS,
    parsePack,
    splitProblems,
    type Pack,
} from '../src/shared/pack.js';
import {addPacks, getPacks, removePack} from '../src/packs.js';
import {packGroups} from '../src/sidepanel/setup.js';
import {importedText} from '../src/options/main.js';

const example = readFileSync('docs/question-pack-example.md', 'utf8');

const parsed = (markdown: string): Pack => {
    const result = parsePack(markdown, 'id');
    if ('error' in result) {
        throw new Error(result.error);
    }

    return result;
};

describe('parsePack', () => {
    it('parses the example pack into every field', () => {
        const pack = parsed(example);
        expect(pack.id).toBe('id');
        expect(pack.title).toBe('Top-k frequent elements');
        expect(pack.problem).toMatch(/^Given an integer array `nums` and an integer `k`, return the `k` most frequent elements/u);
        expect(pack.problem).toContain('Constraints: `1 <= len(nums) <= 10^5`');
        expect(pack.problem).not.toContain('Import this file');
        // Raw text with the fence kept; the "# ..." comment inside it is not a heading.
        expect(pack.reference).toMatch(/^Count with a hash map/u);
        expect(pack.reference).toContain('```python\nimport heapq');
        expect(pack.reference).toContain('    # A heap of size k keeps this O(n log k)\n');
        expect(pack.reference.endsWith('```')).toBe(true);
        expect(pack.pitfalls).toHaveLength(4);
        expect(pack.pitfalls[1]).toBe('Pushing every element onto the heap without popping, so the heap grows to n.');
        expect(pack.hints).toEqual([
            'How would you count how often each value appears in one pass?',
            'Do you need every element fully sorted, or only the top k?',
            'What does a heap of size k give you? Which end do you pop?',
        ]);
        expect(pack.scoring).toContain('heap of size k');
        expect(pack.scoring).not.toMatch(/^\d+:/mu);
        expect(pack.questions).toHaveLength(4);
        expect(pack.questions[0]).toBe('What is the time complexity of your solution, and where does it come from?');
    });

    it('needs only a title and a problem; other sections default to empty', () => {
        expect(parsePack('# T\n## Problem\nSolve it.', 'x')).toEqual({
            id: 'x', title: 'T', problem: 'Solve it.', reference: '', pitfalls: [], hints: [], scoring: '', questions: [],
        });
    });

    it('rejects a pack without a title', () => {
        expect(parsePack('## Problem\nSolve it.', 'x')).toEqual({error: 'The pack has no title (a line starting with \'# \').'});
    });

    it('skips an empty title line', () => {
        expect(parsed('# \n# Real title\n## Problem\nP').title).toBe('Real title');
        expect(parsePack('# \n## Problem\nP', 'x')).toEqual({error: 'The pack has no title (a line starting with \'# \').'});
    });

    it('rejects a pack without a Problem section', () => {
        expect(parsePack('# T\n## Hints\n- one', 'x')).toEqual({error: 'It has no \'## Problem\' section.', title: 'T'});
    });

    it('keeps the Scoring section as free text, numbered lines included', () => {
        expect(parsed('# T\n## Problem\nP\n## Scoring\nStrong hire if O(n log k).\n\nexcellent\n4.5: half\n- 5: top\n').scoring)
            .toBe('Strong hire if O(n log k).\n\nexcellent\n4.5: half\n- 5: top');
    });

    it('keeps a code fence in Scoring intact', () => {
        expect(parsed('# T\n## Problem\nP\n## Scoring\n```\n# not a title\n```').scoring).toBe('```\n# not a title\n```');
    });

    it('rejects a pack longer than MAX_PACK_CHARS', () => {
        const long = `# T\n## Problem\n${'x'.repeat(MAX_PACK_CHARS)}`;
        expect(parsePack(long, 'x')).toEqual({error: 'It is longer than 50,000 characters.', title: 'T'});
    });

    it('ignores unknown sections and matches section names case-insensitively', () => {
        const pack = parsed('# T\n## problem\nP\n## Notes for me\n- not a hint\n## HINTS\n- real hint');
        expect(pack.problem).toBe('P');
        expect(pack.hints).toEqual(['real hint']);
        expect(JSON.stringify(pack)).not.toContain('not a hint');
    });

    it('keeps hints in order, bulleted or numbered', () => {
        expect(parsed('# T\n## Problem\nP\n## Hints\n- c\n- a\n- b').hints).toEqual(['c', 'a', 'b']);
        expect(parsed('# T\n## Problem\nP\n## Hints\n3. third\n1. first').hints).toEqual(['third', 'first']);
    });
});

describe('splitProblems', () => {
    it('starts a problem at each title outside a code fence and drops text before the first', () => {
        const file = 'intro\n# A\n## Problem\nPA\n```python\n# not a title\n```\n#hashtag\n# B\n## Problem\nPB';
        expect(splitProblems(file)).toEqual([
            '# A\n## Problem\nPA\n```python\n# not a title\n```\n#hashtag',
            '# B\n## Problem\nPB',
        ]);
    });

    it('keeps a file without a title whole, and does not split on an empty title line', () => {
        expect(splitProblems('no title\nhere')).toEqual(['no title\nhere']);
        expect(splitProblems('# \n# A\n## Problem\nP')).toEqual(['# A\n## Problem\nP']);
    });

    it('splits the example pack into one problem', () => {
        expect(splitProblems(example)).toEqual([example]);
    });

    it('matches multi-space titles and tracks fence delimiters without closing early', () => {
        const file = '#  First\n## Problem\nP1\n```md\n~~~\n# inside fence\n~~~\n```\n#  Second\n## Problem\nP2';
        const parts = splitProblems(file);
        expect(parts).toHaveLength(2);
        expect(parsed(parts[0]).title).toBe('First');
        expect(parsed(parts[0]).problem).toContain('# inside fence');
        expect(parsed(parts[1]).title).toBe('Second');
    });
});

describe('packGroups', () => {
    const pack = (id: string, source?: string): Pack => ({
        id, title: id, problem: 'p', reference: '', pitfalls: [], hints: [], scoring: '', questions: [], ...(source !== undefined && {source}),
    });

    it('groups a file\'s problems where its first one was, and leaves single problems ungrouped', () => {
        const groups = packGroups([pack('old'), pack('a1', 'A'), pack('solo', 'S'), pack('a2', 'A'), pack('b1', 'B'), pack('b2', 'B')]);
        expect(groups.map(g => [g.source, g.packs.map(p => p.id)])).toEqual([
            [undefined, ['old']],
            ['A', ['a1', 'a2']],
            [undefined, ['solo']],
            ['B', ['b1', 'b2']],
        ]);
    });
});

describe('importedText', () => {
    it('names one problem, or counts and names several', () => {
        expect(importedText(['A'])).toBe('Imported "A".');
        expect(importedText(['A', 'B'])).toBe('Imported 2 problems: "A", "B".');
    });
});

describe('pack storage', () => {
    let data: Record<string, unknown>;
    beforeEach(() => {
        data = {};
        (globalThis as any).chrome = {
            storage: {
                local: {
                    get: async (k: string) => (Object.hasOwn(data, k) ? {[k]: data[k]} : {}),
                    async set(o: Record<string, unknown>) {
                        Object.assign(data, o);
                    },
                },
            },
        };
    });

    it('has no packs before any import (settings from older versions have none)', async () => {
        expect(await getPacks()).toEqual([]);
    });

    it('adds a one-problem pack under a new id, lists it, and removes it', async () => {
        const added = await addPacks(example);
        expect('error' in added).toBe(false);
        const [{id}] = added as Pack[];
        expect(id).toMatch(/^[\d\-a-f]{36}$/u);
        expect(data.packs).toEqual([{id, markdown: example}]);
        const packs = await getPacks();
        expect(packs.map(p => p.title)).toEqual(['Top-k frequent elements']);
        await removePack(id);
        expect(await getPacks()).toEqual([]);
    });

    it('stores each problem of a file on its own, with the file name, in order', async () => {
        const file = 'Notes for the interviewers.\n\n# One\n## Problem\nP1\n\n# Two\n## Problem\nP2\n## Hints\n- h\n';
        const added = await addPacks(file, 'Arrays.md') as Pack[];
        expect(added.map(p => [p.title, p.problem, p.source])).toEqual([['One', 'P1', 'Arrays'], ['Two', 'P2', 'Arrays']]);
        expect((data.packs as any[]).map(entry => [entry.markdown, entry.source])).toEqual([
            ['# One\n## Problem\nP1\n', 'Arrays'],
            ['# Two\n## Problem\nP2\n## Hints\n- h\n', 'Arrays'],
        ]);
        const listed = await getPacks();
        expect(listed.map(p => [p.title, p.source, p.hints])).toEqual([['One', 'Arrays', []], ['Two', 'Arrays', ['h']]]);
        await removePack(added[0].id);
        const left = await getPacks();
        expect(left.map(p => p.title)).toEqual(['Two']);
    });

    it('stores none of a file\'s problems when one does not parse, and names it', async () => {
        expect(await addPacks('# One\n## Problem\nP1\n# Two\n## Hints\n- h\n')).toEqual({error: 'Problem 2, "Two": It has no \'## Problem\' section.'});
        expect(await addPacks('# Solo\n## Hints\n- h\n')).toEqual({error: '"Solo": It has no \'## Problem\' section.'});
        expect(data.packs).toBeUndefined();
    });

    it('stores nothing for a file without a title (ignoring # comments inside code fences)', async () => {
        expect(await addPacks('no title')).toEqual({error: 'The pack has no title (a line starting with \'# \').'});
        expect(await addPacks('```python\n# comment\n```')).toEqual({error: 'The pack has no title (a line starting with \'# \').'});
        expect(data.packs).toBeUndefined();
    });

    it('rejects a file longer than MAX_FILE_CHARS', async () => {
        expect(await addPacks(`# T\n## Problem\n${'x'.repeat(MAX_FILE_CHARS)}`)).toEqual({error: 'The file is longer than 500,000 characters.'});
    });

    it('skips stored entries that no longer parse', async () => {
        data.packs = [{id: 'bad', markdown: 'no title'}, {id: 'good', markdown: '# Good\n## Problem\nP'}];
        const packs = await getPacks();
        expect(packs.map(p => p.id)).toEqual(['good']);
    });
});
