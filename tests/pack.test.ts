import {readFileSync} from 'node:fs';
import {
    beforeEach,
    describe,
    expect,
    it,
} from 'vitest';
import {MAX_PACK_CHARS, parsePack, type Pack} from '../src/shared/pack.js';
import {addPack, getPacks, removePack} from '../src/packs.js';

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
        expect(Object.keys(pack.scoring)).toEqual(['1', '2', '3', '4', '5']);
        expect(pack.scoring[4]).toBe('Correct and explains its cost: a full sort, or a heap with minor issues, up to a heap of size k or bucket sort with clear names that states O(n log k) or O(n).');
        expect(pack.questions).toHaveLength(4);
        expect(pack.questions[0]).toBe('What is the time complexity of your solution, and where does it come from?');
    });

    it('needs only a title and a problem; other sections default to empty', () => {
        expect(parsePack('# T\n## Problem\nSolve it.', 'x')).toEqual({
            id: 'x', title: 'T', problem: 'Solve it.', reference: '', pitfalls: [], hints: [], scoring: {}, questions: [],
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
        expect(parsePack('# T\n## Hints\n- one', 'x')).toEqual({error: 'The pack has no \'## Problem\' section.'});
    });

    it('rejects a scoring line without a whole score from 0 to 100', () => {
        const error = (line: string) => ({error: `Scoring line '${line}' must start with a whole score from 0 to 100.`});
        expect(parsePack('# T\n## Problem\nP\n## Scoring\n5: good\n101: too high', 'x')).toEqual(error('101: too high'));
        expect(parsePack('# T\n## Problem\nP\n## Scoring\n4.5: half', 'x')).toEqual(error('4.5: half'));
        expect(parsePack('# T\n## Problem\nP\n## Scoring\nexcellent', 'x')).toEqual(error('excellent'));
    });

    it('accepts any whole score from 0 to 100', () => {
        expect(parsed('# T\n## Problem\nP\n## Scoring\n0: nothing\n- 73: decent\n100: perfect').scoring).toEqual({0: 'nothing', 73: 'decent', 100: 'perfect'});
    });

    it('rejects a pack longer than MAX_PACK_CHARS', () => {
        const long = `# T\n## Problem\n${'x'.repeat(MAX_PACK_CHARS)}`;
        expect(parsePack(long, 'x')).toEqual({error: 'The pack is longer than 50,000 characters.'});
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

    it('accepts scoring lines as "5: text" and "- 5: text"', () => {
        expect(parsed('# T\n## Problem\nP\n## Scoring\n5: plain\n- 6: bulleted').scoring).toEqual({5: 'plain', 6: 'bulleted'});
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

    it('adds a pack under a new id, lists it, and removes it', async () => {
        const added = await addPack(example);
        expect('error' in added).toBe(false);
        const {id} = added as Pack;
        expect(id).toMatch(/^[\d\-a-f]{36}$/u);
        expect(data.packs).toEqual([{id, markdown: example}]);
        const packs = await getPacks();
        expect(packs.map(p => p.title)).toEqual(['Top-k frequent elements']);
        await removePack(id);
        expect(await getPacks()).toEqual([]);
    });

    it('stores nothing for a pack that does not parse', async () => {
        expect(await addPack('no title')).toEqual({error: 'The pack has no title (a line starting with \'# \').'});
        expect(data.packs).toBeUndefined();
    });

    it('skips stored entries that no longer parse', async () => {
        data.packs = [{id: 'bad', markdown: 'no title'}, {id: 'good', markdown: '# Good\n## Problem\nP'}];
        const packs = await getPacks();
        expect(packs.map(p => p.id)).toEqual(['good']);
    });
});
