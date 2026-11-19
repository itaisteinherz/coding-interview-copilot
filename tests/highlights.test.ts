import {describe, expect, it} from 'vitest';
import {issueItems} from '../src/shared/highlights.js';
import type {Issue, Review} from '../src/shared/types.js';

const rev = (issues: Issue[]): Review => ({
    score: 1, scoreRationale: '', issues, questions: [], reviewedCode: '', reviewedVersionId: 1, reviewedAt: 0, servedBy: 'm',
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
