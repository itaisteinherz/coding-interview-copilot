import {matchLines} from './line-map.js';
import type {Issue, Question} from './types.js';

/**
How one review's issues and questions relate to the review before it in the same tab.
`issues[i]` tags the current review's issue i; `fixed` holds the previous review's issues with no match (their
lines refer to the previous review's code); `newQuestions[i]` is true when the previous review had no such question.
*/
export type ReviewDiff = {
    issues: Array<'new' | 'same'>;
    fixed: Issue[];
    newQuestions: boolean[];
};

/**
Two messages about the same problem share at least this share of their words (token Jaccard). Rewordings by the
model typically score 0.5 to 0.9; different problems on the same line rarely reach 0.25.
*/
export const ISSUE_TEXT_THRESHOLD = 0.4;
/**
Questions are shorter and more formulaic ("Why …?", "What happens …?"), so they need a closer match.
*/
export const QUESTION_TEXT_THRESHOLD = 0.5;
/**
Mapped ranges this many lines apart still count as the same place (the model often points one line off).
*/
export const LINE_SLACK = 2;

/**
The words of a message: lowercase runs of letters, digits and underscores (so `heapq.heappush` is two words).
*/
export function words(text: string): Set<string> {
    return new Set(text.toLowerCase().split(/[^\p{Letter}\p{Number}_]+/u).filter(w => w !== ''));
}

export function jaccard(a: Set<string>, b: Set<string>): number {
    let shared = 0;
    for (const w of a) {
        if (b.has(w)) {
            shared++;
        }
    }

    const union = a.size + b.size - shared;
    return union === 0 ? 0 : shared / union;
}

type IssueLike = Pick<Issue, 'line' | 'endLine' | 'category' | 'message'>;

const rangeOf = (i: IssueLike): [number, number] | null =>
    (i.line === null ? null : [i.line, Math.max(i.endLine ?? i.line, i.line)]);

/**
Same category, similar text and, when both have lines, overlapping or nearby lines once the previous issue's
lines are mapped onto the current code with `mapLine`. A line-less ("general") issue matches on category and text.
*/
export function isSameIssue(previous: IssueLike, current: IssueLike, mapLine: (line: number) => number = n => n): boolean {
    return issueScore(previous, current, mapLine) > 0;
}

/**
The text similarity of a matching pair, 0 when they do not match.
*/
function issueScore(previous: IssueLike, current: IssueLike, mapLine: (line: number) => number): number {
    if (previous.category !== current.category) {
        return 0;
    }

    const text = jaccard(words(previous.message), words(current.message));
    if (text < ISSUE_TEXT_THRESHOLD) {
        return 0;
    }

    const was = rangeOf(previous);
    const is = rangeOf(current);
    if (was && is) {
        const start = mapLine(was[0]);
        const end = Math.max(start, mapLine(was[1]));
        if (is[0] > end + LINE_SLACK || start > is[1] + LINE_SLACK) {
            return 0;
        }
    }

    return text;
}

export function isSameQuestion(a: string, b: string): boolean {
    return jaccard(words(a), words(b)) >= QUESTION_TEXT_THRESHOLD;
}

/**
Maps a 1-based line of `before` onto `after` with the LCS line matcher. A changed line takes the place of the
nearest unchanged line above it (or below, at the top of the file); without any anchor it stays where it was.
*/
export function makeApproxLineMapper(before: string | undefined, after: string | undefined): (line: number) => number {
    if (typeof before !== 'string' || typeof after !== 'string' || before === after) {
        return line => line;
    }

    const map = matchLines(before.split('\n'), after.split('\n'));
    return line => {
        const index = line - 1;
        if (index < 0 || index >= map.length) {
            return line;
        }

        for (let p = index; p >= 0; p--) {
            if (map[p] >= 0) {
                return map[p] + 1 + (index - p);
            }
        }

        for (let q = index + 1; q < map.length; q++) {
            if (map[q] >= 0) {
                return Math.max(1, map[q] + 1 - (q - index));
            }
        }

        return line;
    };
}

type ReviewLike = {reviewedCode?: string; issues: Issue[]; questions: Question[]};

/**
Matches the current review's issues to the previous one's: best text match first, each previous issue used once.
*/
export function diffReviews(previous: ReviewLike, current: ReviewLike): ReviewDiff {
    const mapLine = makeApproxLineMapper(previous.reviewedCode, current.reviewedCode);
    const pairs: Array<{p: number; c: number; score: number}> = [];
    for (const [p, was] of previous.issues.entries()) {
        for (const [c, is] of current.issues.entries()) {
            const score = issueScore(was, is, mapLine);
            if (score > 0) {
                pairs.push({p, c, score});
            }
        }
    }

    pairs.sort((a, b) => (b.score === a.score ? (a.c === b.c ? a.p - b.p : a.c - b.c) : b.score - a.score));
    const usedPrevious = new Set<number>();
    const issues: ReviewDiff['issues'] = current.issues.map(() => 'new');
    for (const {p, c} of pairs) {
        if (usedPrevious.has(p) || issues[c] === 'same') {
            continue;
        }

        usedPrevious.add(p);
        issues[c] = 'same';
    }

    return {
        issues,
        fixed: previous.issues.filter((_, p) => !usedPrevious.has(p)),
        newQuestions: current.questions.map(q => previous.questions.every(o => !isSameQuestion(o.question, q.question))),
    };
}

const count = (n: number, word: string) => `${n} ${word}`;

/**
One short line for the timeline: "1 fixed, 1 new", "no issue changes", or for a first review its issue count.
*/
export function changeText(diff: Pick<ReviewDiff, 'issues' | 'fixed'> | null, issueCount = 0): string {
    if (!diff) {
        return `first review · ${issueCount === 0 ? 'no issues' : `${issueCount} issue${issueCount === 1 ? '' : 's'}`}`;
    }

    const fixed = diff.fixed.length;
    const added = diff.issues.filter(t => t === 'new').length;
    const parts = [fixed > 0 ? count(fixed, 'fixed') : '', added > 0 ? count(added, 'new') : ''].filter(Boolean);
    return parts.length === 0 ? 'no issue changes' : parts.join(', ');
}
