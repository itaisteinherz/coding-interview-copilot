import {lineDiff} from '../shared/diff.js';
import {
    bandOf,
    deltaText,
    isSameScale,
    type Band,
    type ScoreScale,
} from '../shared/score.js';
import {clock, formatScore} from './format.js';
import type {HistoryReview, HistorySnapshot, Session} from './types.js';

export const UNREVIEWED_INTERVAL_MS = 5 * 60_000;

export type JourneyDelta = {dir: 'up' | 'down' | 'flat'; symbol: string; title: string};

export type JourneyStep = {
    key: number;
    kind: 'review' | 'edit';
    at: number;
    score: number | null;
    scale: ScoreScale | undefined;
    band: Band | null;
    delta: JourneyDelta | null;
    summary: string;
    title: string;
    code: string | undefined;
    previousCode: string | undefined;
    review?: HistoryReview;
    hasIntegrity: boolean;
};

const DEFINITION_RE = /^\s*(?:export\s+)?(?:async\s+)?(?:def|function|class|fn|func|interface|type)\s+(?<name>[A-Z_a-z]\w*)/u;
const ASSERTION_RE = /^\s*(?:assert\b|expect\(|test\(|it\()/u;
const BRACE_ONLY_RE = /^[(),;[\]{}]+$/u;
const MAX_FALLBACK_CHARS = 52;

const collapseNewlines = (text: string): string => text
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => line !== '')
    .join(' ');

// Pre-v0.6.0 stored reviews lack `scale`; widen at the boundary so checks stay type-safe.
const scaleOf = (review: HistoryReview): ScoreScale | undefined => review.scale;

function storedSummaryText(summary: HistoryReview['summary'] | string | undefined): string {
    if (typeof summary === 'string') {
        return collapseNewlines(summary);
    }

    return summary !== undefined && summary !== null && typeof summary.overall === 'string'
        ? collapseNewlines(summary.overall)
        : '';
}

function reviewSummary(review: HistoryReview, index: number): string {
    if (typeof review.changeSummary === 'string') {
        const cleaned = collapseNewlines(review.changeSummary);
        if (cleaned !== '') {
            return cleaned;
        }
    }

    const fallback = storedSummaryText(review.summary);
    if (fallback !== '') {
        return fallback;
    }

    return index === 0 ? 'First review' : 'Reviewed';
}

function reviewDelta(previous: HistoryReview | undefined, current: HistoryReview): JourneyDelta {
    if (previous === undefined) {
        return {dir: 'flat', symbol: '', title: 'First review'};
    }

    const previousScale = scaleOf(previous);
    const currentScale = scaleOf(current);
    if (previousScale === undefined || currentScale === undefined) {
        return {dir: 'flat', symbol: '', title: 'Score range not recorded'};
    }

    if (isSameScale(previousScale, currentScale)) {
        const delta = deltaText(previous.score, current.score);
        return {
            dir: delta.dir,
            symbol: delta.text.slice(0, 1),
            title: `${delta.word} ${previous.score}`,
        };
    }

    return {dir: 'flat', symbol: '', title: 'The score range changed'};
}

function firstChangedLineIndex(diff: ReturnType<typeof lineDiff>): number {
    let currentNewLine = 0;
    for (const [i, line] of diff.entries()) {
        if (line.op === 'same') {
            if (line.newNo !== null) {
                currentNewLine = line.newNo;
            }

            continue;
        }

        if (line.op === 'add') {
            return (line.newNo ?? currentNewLine) - 1;
        }

        // `del`: peek past consecutive deletions; if an `add` follows, this is a replacement hunk.
        let next = i + 1;
        while (next < diff.length && diff[next].op === 'del') {
            next++;
        }

        const replacement = next < diff.length && diff[next].op === 'add' ? diff[next] : undefined;
        return (replacement?.newNo ?? currentNewLine) - 1;
    }

    return -1;
}

function enclosingDefinitionName(diff: ReturnType<typeof lineDiff>, code: string): string | undefined {
    const firstChangedIndex = firstChangedLineIndex(diff);
    if (firstChangedIndex < 0) {
        return undefined;
    }

    const codeLines = code === '' ? [] : code.split('\n');
    for (let i = Math.min(firstChangedIndex, codeLines.length - 1); i >= 0; i--) {
        const match = DEFINITION_RE.exec(codeLines[i]);
        const name = match?.groups?.name;
        if (name !== undefined) {
            return name;
        }
    }

    return undefined;
}

function addedDefinitionNames(diff: ReturnType<typeof lineDiff>, added: ReturnType<typeof lineDiff>): string[] {
    const removedNames = new Set<string>();
    for (const line of diff) {
        if (line.op !== 'del') {
            continue;
        }

        const name = DEFINITION_RE.exec(line.text)?.groups?.name;
        if (name !== undefined) {
            removedNames.add(name);
        }
    }

    const addedNames: string[] = [];
    for (const line of added) {
        const name = DEFINITION_RE.exec(line.text)?.groups?.name;
        if (name !== undefined && !removedNames.has(name) && !addedNames.includes(name)) {
            addedNames.push(name);
        }
    }

    return addedNames;
}

function firstMeaningfulLine(added: ReturnType<typeof lineDiff>): string | undefined {
    for (const line of added) {
        const trimmed = line.text.trim();
        if (trimmed !== '' && !BRACE_ONLY_RE.test(trimmed)) {
            return trimmed.length > MAX_FALLBACK_CHARS
                ? `${trimmed.slice(0, MAX_FALLBACK_CHARS - 1)}…`
                : trimmed;
        }
    }

    return undefined;
}

/**
Content-based one-line description of what changed between two code versions (never raw line counts).
*/
export function summarizeCodeChange(previousCode: string | undefined, code: string): string {
    const diff = lineDiff(previousCode ?? '', code);
    const added = diff.filter(line => line.op === 'add');

    const addedNames = addedDefinitionNames(diff, added);
    if (addedNames.length > 0) {
        const listed = addedNames.slice(0, 2).join(', ');
        return previousCode === undefined ? `Defined ${listed}` : `Added ${listed}`;
    }

    const assertionCount = added.filter(line => ASSERTION_RE.test(line.text)).length;
    if (assertionCount === 1) {
        return 'Added assertion test case';
    }

    if (assertionCount > 1) {
        return 'Added test assertions';
    }

    const enclosing = enclosingDefinitionName(diff, code);
    if (enclosing !== undefined) {
        return `Updated ${enclosing}()`;
    }

    const fallbackLine = firstMeaningfulLine(added);
    if (fallbackLine !== undefined) {
        return fallbackLine;
    }

    return previousCode === undefined ? 'Initial code' : 'Updated code';
}

function unreviewedJourney(snapshots: HistorySnapshot[]): JourneyStep[] {
    if (snapshots.length === 0) {
        return [];
    }

    const picked: HistorySnapshot[] = [snapshots[0]];
    for (let i = 1; i < snapshots.length; i++) {
        const snap = snapshots[i];
        if (snap.at - picked.at(-1)!.at >= UNREVIEWED_INTERVAL_MS) {
            picked.push(snap);
        }
    }

    const last = snapshots.at(-1)!;
    if (picked.at(-1) !== last) {
        picked.push(last);
    }

    return picked.map((snap, index) => {
        const previousCode = index === 0 ? undefined : picked[index - 1].code;
        const summary = summarizeCodeChange(previousCode, snap.code);
        return {
            key: snap.seq,
            kind: 'edit',
            at: snap.at,
            score: null,
            scale: undefined,
            band: null,
            delta: null,
            summary,
            title: `${clock(snap.at)} — ${summary}`,
            code: snap.code,
            previousCode,
            hasIntegrity: false,
        };
    });
}

/**
Chronological milestone journey for a session: every review (plus one trailing unreviewed edit if the pad
changed afterwards), or 5-minute content milestones when the session has no reviews.
*/
export function buildJourney(session: Session): JourneyStep[] {
    if (session.reviews.length === 0) {
        return unreviewedJourney(session.snapshots);
    }

    const bySeq = new Map<number, HistorySnapshot>(session.snapshots.map(snap => [snap.seq, snap]));
    const reviews = [...session.reviews].sort((a, b) => a.at - b.at);
    const steps: JourneyStep[] = [];
    const usedKeys = new Set<number>();
    let lastReviewedCode: string | undefined;

    const allocKey = (preferred: number | undefined, fallbackSeed: number): number => {
        if (preferred !== undefined && !usedKeys.has(preferred)) {
            usedKeys.add(preferred);
            return preferred;
        }

        let key = fallbackSeed;
        while (usedKeys.has(key)) {
            key--;
        }

        usedKeys.add(key);
        return key;
    };

    for (const [index, review] of reviews.entries()) {
        const snap = bySeq.get(review.snapshotSeq);
        const scale = scaleOf(review);
        const summary = reviewSummary(review, index);
        const previousCode = lastReviewedCode;
        if (snap !== undefined) {
            lastReviewedCode = snap.code;
        }

        steps.push({
            key: allocKey(snap?.seq, -(index + 1)),
            kind: 'review',
            at: review.at,
            score: review.score,
            scale,
            band: scale === undefined ? null : bandOf(review.score, scale),
            delta: reviewDelta(index > 0 ? reviews[index - 1] : undefined, review),
            summary,
            title: `#${index + 1} · ${clock(review.at)} · ${formatScore(review.score, scale)} — ${summary}`,
            code: snap?.code,
            previousCode,
            review,
            hasIntegrity: review.issues.some(issue => issue.category === 'integrity'),
        });
    }

    const lastReview = reviews.at(-1)!;
    const lastReviewSnap = bySeq.get(lastReview.snapshotSeq);
    const lastReviewSnapAt = lastReviewSnap?.at ?? lastReview.at;
    const lastSnap = session.snapshots.at(-1);
    if (
        lastSnap !== undefined
        && lastSnap.seq !== lastReview.snapshotSeq
        && lastSnap.code !== lastReviewedCode
        && lastSnap.at >= lastReviewSnapAt
    ) {
        const summary = summarizeCodeChange(lastReviewedCode, lastSnap.code);
        steps.push({
            key: allocKey(lastSnap.seq, -(steps.length + 1)),
            kind: 'edit',
            at: lastSnap.at,
            score: null,
            scale: undefined,
            band: null,
            delta: null,
            summary,
            title: `${clock(lastSnap.at)} — ${summary} (unreviewed)`,
            code: lastSnap.code,
            previousCode: lastReviewedCode,
            hasIntegrity: false,
        });
    }

    return steps;
}

/**
Scores compatible with the session's final review scale for a sparkline, or null when unreviewed / missing scale.
*/
export function sessionSparklineScores(session: Session): {scores: number[]; scale: ScoreScale; band: Band} | null {
    const reviews = [...session.reviews].sort((a, b) => a.at - b.at);
    const last = reviews.at(-1);
    const lastScale = last === undefined ? undefined : scaleOf(last);
    if (last === undefined || lastScale === undefined) {
        return null;
    }

    const scores = reviews
        .filter(review => {
            const scale = scaleOf(review);
            return scale !== undefined && isSameScale(scale, lastScale);
        })
        .map(review => review.score);

    return {
        scores,
        scale: lastScale,
        band: bandOf(last.score, lastScale),
    };
}
