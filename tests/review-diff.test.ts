import {describe, expect, it} from 'vitest';
import {
    ISSUE_TEXT_THRESHOLD,
    QUESTION_TEXT_THRESHOLD,
    changeText,
    diffReviews,
    isSameIssue,
    isSameQuestion,
    jaccard,
    words,
} from '../src/shared/review-diff.js';
import type {Issue} from '../src/shared/types.js';

const issue = (line: number | null, message: string, category: Issue['category'] = 'bug', endLine: number | null = null): Issue => ({
    line, endLine, severity: 'warning', category, message,
});
const code = (...rows: string[]) => rows.join('\n');
const BEFORE = code('def f(k):', '    heap = []', '    for x in xs:', '        heappush(heap, x)', '    return heap');
// Two lines inserted at the top: every old line moves down by two.
const AFTER = code('import heapq', '', ...BEFORE.split('\n'));

describe('words and jaccard', () => {
    it('lowercases, drops backticks and punctuation, keeps code identifiers whole', () => {
        expect([...words('No guard for `k <= 0`.')]).toEqual(['no', 'guard', 'for', 'k', '0']);
        expect([...words('heapq.heappushpop(heap)')]).toEqual(['heapq', 'heappushpop', 'heap']);
    });

    it('is 1 for equal sets, 0 for disjoint ones and for two empty texts', () => {
        expect(jaccard(words('a b c'), words('c b a'))).toBe(1);
        expect(jaccard(words('a b'), words('c d'))).toBe(0);
        expect(jaccard(words(''), words(''))).toBe(0);
        expect(jaccard(words('a b c d'), words('a b c e'))).toBeCloseTo(3 / 5);
    });
});

describe('isSameIssue', () => {
    const map = (n: number) => n + 2; // The insert above: old line n is now n + 2

    it('matches a reworded message on the same (mapped) lines and category', () => {
        const before = issue(4, 'Heap is never trimmed to size k, so it grows to n.');
        const after = issue(6, 'The heap is never trimmed to k items; it grows to n.');
        expect(isSameIssue(before, after, map)).toBe(true);
    });

    it('allows a nearby line (within 2) but not a far one', () => {
        const before = issue(4, 'Heap is never trimmed to size k.');
        expect(isSameIssue(before, issue(8, 'Heap is never trimmed to size k.'), map)).toBe(true);
        expect(isSameIssue(before, issue(12, 'Heap is never trimmed to size k.'), map)).toBe(false);
    });

    it('needs the same category', () => {
        expect(isSameIssue(issue(4, 'Heap is never trimmed', 'bug'), issue(6, 'Heap is never trimmed', 'smell'), map)).toBe(false);
    });

    it('rejects different text on the same line (below the threshold)', () => {
        const a = issue(4, 'Heap is never trimmed to size k.');
        const b = issue(6, 'Mutable default argument shared between calls.');
        expect(jaccard(words(a.message), words(b.message))).toBeLessThan(ISSUE_TEXT_THRESHOLD);
        expect(isSameIssue(a, b, map)).toBe(false);
    });

    it('matches line-less (general) issues on category and text alone', () => {
        expect(isSameIssue(issue(null, 'No tests for empty input.'), issue(null, 'There are no tests for empty input.'), map)).toBe(true);
        expect(isSameIssue(issue(null, 'No tests for empty input.'), issue(9, 'No tests for empty input.'), map)).toBe(true);
        expect(isSameIssue(issue(null, 'No tests for empty input.', 'smell'), issue(null, 'No tests for empty input.', 'bug'), map)).toBe(false);
    });

    it('a ranged issue overlaps a single line inside it', () => {
        expect(isSameIssue(issue(3, 'Loop pushes every element on the heap.', 'complexity', 4), issue(6, 'Loop pushes every element onto the heap.', 'complexity'), map)).toBe(true);
    });
});

describe('isSameQuestion', () => {
    it('matches rewordings and differing punctuation, not different questions', () => {
        expect(isSameQuestion('Why a min-heap of size k?', 'Why a min-heap of size k rather than sorting?')).toBe(true);
        expect(isSameQuestion('What happens with ties?', 'What happens with ties')).toBe(true);
        expect(jaccard(words('Can you do this in O(n)?'), words('What happens with ties?'))).toBeLessThan(QUESTION_TEXT_THRESHOLD);
        expect(isSameQuestion('Can you do this in O(n)?', 'What happens with ties?')).toBe(false);
    });
});

describe('diffReviews', () => {
    it('tags each current issue new or same, and lists unmatched previous issues as fixed', () => {
        const previous = {
            reviewedCode: BEFORE,
            issues: [issue(4, 'Heap is never trimmed to size k.'), issue(1, 'No guard for `k <= 0`.'), issue(null, 'No tests.', 'smell')],
            questions: [{question: 'Why a heap?', why: '', lines: []}],
        };
        const current = {
            reviewedCode: AFTER,
            issues: [issue(null, 'No tests.', 'smell'), issue(6, 'The heap is never trimmed to size k.'), issue(7, 'Returns the heap unsorted.', 'smell')],
            questions: [{question: 'Why a heap?', why: '', lines: []}, {question: 'Can you do it in O(n)?', why: '', lines: []}],
        };
        const d = diffReviews(previous, current);
        expect(d.issues).toEqual(['same', 'same', 'new']);
        expect(d.fixed.map(i => i.message)).toEqual(['No guard for `k <= 0`.']);
        expect(d.newQuestions).toEqual([false, true]);
    });

    it('matches each previous issue at most once (two identical current issues: one is new)', () => {
        const previous = {reviewedCode: BEFORE, issues: [issue(4, 'Heap grows')], questions: []};
        const current = {reviewedCode: BEFORE, issues: [issue(4, 'Heap grows'), issue(4, 'Heap grows')], questions: []};
        expect(diffReviews(previous, current).issues).toEqual(['same', 'new']);
    });

    it('prefers the closest text when two previous issues could match', () => {
        const previous = {reviewedCode: BEFORE, issues: [issue(4, 'heap grows without a bound'), issue(4, 'heap grows without a size bound k')], questions: []};
        const current = {reviewedCode: BEFORE, issues: [issue(4, 'heap grows without a size bound k')], questions: []};
        const d = diffReviews(previous, current);
        expect(d.issues).toEqual(['same']);
        expect(d.fixed.map(i => i.message)).toEqual(['heap grows without a bound']);
    });

    it('falls back to the nearest unchanged line above when the issue line itself was edited', () => {
        const edited = code('import heapq', '', 'def f(k):', '    heap = []', '    for x in xs:', '        heapq.heappush(heap, x)  # edited', '    return heap');
        const previous = {reviewedCode: BEFORE, issues: [issue(4, 'Heap push without bound')], questions: []};
        const current = {reviewedCode: edited, issues: [issue(6, 'Heap push without a bound')], questions: []};
        expect(diffReviews(previous, current).issues).toEqual(['same']);
    });

    it('works for a review persisted without reviewedCode (lines taken as they are)', () => {
        const previous = {issues: [issue(4, 'Heap grows')], questions: []};
        const current = {reviewedCode: BEFORE, issues: [issue(4, 'Heap grows')], questions: []};
        expect(diffReviews(previous, current).issues).toEqual(['same']);
    });
});

describe('changeText', () => {
    it('says what changed, in plain words', () => {
        expect(changeText({issues: ['same', 'new'], fixed: [issue(1, 'x')], newQuestions: []})).toBe('1 fixed, 1 new');
        expect(changeText({issues: ['new', 'new'], fixed: [], newQuestions: []})).toBe('2 new');
        expect(changeText({issues: ['same'], fixed: [], newQuestions: []})).toBe('no issue changes');
        expect(changeText(null, 3)).toBe('first review · 3 issues');
        expect(changeText(null, 0)).toBe('first review · no issues');
    });
});
