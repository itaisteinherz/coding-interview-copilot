import {describe, expect, it} from 'vitest';
import {issueItems, sanitizeHighlightItems} from '../src/shared/highlights.js';
import type {Issue, Review} from '../src/shared/types.js';

const rev = (issues: Issue[]): Review => ({
    score: 1, scale: {min: 1, max: 6}, summary: {
        overall: '', strengths: '', weaknesses: '', complexity: '',
    }, issues, questions: [], reviewedCode: '', reviewedVersionId: 1, reviewedAt: 0, servedBy: 'm',
});
const issue = (line: number | null, endLine: number | null): Issue => ({
    line, endLine, severity: 'warning', category: 'bug', message: 'm',
});

describe('issueItems', () => {
    it('skips issues without a line', () => {
        const issues = [issue(null, null), issue(null, 5)];
        expect(issueItems(rev(issues))).toEqual([]);
    });
    it('uses endLine, falling back to line', () => {
        const issues = [issue(2, 4), issue(3, null)];
        expect(issueItems(rev(issues))).toEqual([
            {
                start: 2, end: 4, severity: 'warning', category: 'bug', message: 'm',
            },
            {
                start: 3, end: 3, severity: 'warning', category: 'bug', message: 'm',
            },
        ]);
    });
    it('clamps endLine below line to line', () => {
        const issues = [issue(5, 2)];
        expect(issueItems(rev(issues))[0]).toMatchObject({start: 5, end: 5});
    });
});

describe('sanitizeHighlightItems', () => {
    const ok = {
        start: 1, end: 2, severity: 'error', category: 'integrity', message: 'm',
    };
    it('returns null for a non-array', () => {
        for (const x of [undefined, null, 'x', 5, {length: 1, 0: ok}]) {
            expect(sanitizeHighlightItems(x)).toBeNull();
        }
    });
    it('keeps valid items as fresh plain objects with only the known fields', () => {
        const out = sanitizeHighlightItems([{...ok, extra: 1}]);
        expect(out).toEqual([ok]);
    });
    it('drops non-objects, bad lines, unknown severity/category and non-string messages', () => {
        const bad = [
            null,
            'x',
            3,
            [],
            {...ok, start: 0},
            {...ok, start: -1},
            {...ok, start: 1.5},
            {...ok, end: NaN},
            {...ok, start: '1'},
            {...ok, start: 3, end: 2},
            {...ok, end: Infinity},
            {...ok, severity: 'fatal'},
            {...ok, category: 'nope'},
            {...ok, message: 5},
            {...ok, message: undefined},
        ];
        expect(sanitizeHighlightItems([...bad, ok])).toEqual([ok]);
    });
    it('caps to the first 100 valid items', () => {
        const items = [null, ...Array.from({length: 150}, (_, i) => ({...ok, start: i + 1, end: i + 1}))];
        const out = sanitizeHighlightItems(items)!;
        expect(out).toHaveLength(100);
        expect(out[0].start).toBe(1);
        expect(out[99].start).toBe(100);
    });
    it('truncates messages to 500 chars', () => {
        expect(sanitizeHighlightItems([{...ok, message: 'y'.repeat(2000)}])![0].message).toBe('y'.repeat(500));
    });
});
