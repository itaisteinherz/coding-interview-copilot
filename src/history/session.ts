import type {Review, Snapshot} from '../shared/types.js';
import type {
    HistoryIndex,
    HistoryReview,
    HistorySnapshot,
    Session,
    SessionMeta,
} from './types.js';

const minute = 60_000;
const day = 24 * 60 * minute;

/**
A pad idle for this long starts a new session the next time it changes.
*/
export const SESSION_GAP_MS = 2 * 60 * minute;
/**
A snapshot less than this much newer than the last one replaces it (a typing burst keeps its settled state).
*/
export const COALESCE_MS = 5000;
export const RETENTION_MS = 30 * day;
export const PRUNE_EVERY_MS = day;

/**
Per-session caps. Past them, unreviewed snapshots in the middle are dropped evenly; the first, the last
and every reviewed snapshot are always kept.
*/
export type Caps = {maxSnapshots: number; maxCodeChars: number};
export const DEFAULT_CAPS: Caps = {maxSnapshots: 2000, maxCodeChars: 5_000_000};

/**
When the event happened (worker clock), the problem statement at the time, and the caps to enforce.
*/
export type RecordContext = {now: number; problem?: string; caps?: Caps};

export function newSession(id: string, padUrl: string, at: number): Session {
    return {
        id, padUrl, startedAt: at, lastActivityAt: at, language: '', problem: '', nextSeq: 1, snapshots: [], reviews: [],
    };
}

/**
The open session for this pad, or undefined when there is none or it has been idle for SESSION_GAP_MS.
*/
export function pickSession(index: HistoryIndex, padUrl: string, now: number): string | undefined {
    let best: SessionMeta | undefined;
    for (const meta of Object.values(index)) {
        if (meta.padUrl === padUrl && (!best || meta.lastActivityAt > best.lastActivityAt)) {
            best = meta;
        }
    }

    return best && now - best.lastActivityAt < SESSION_GAP_MS ? best.id : undefined;
}

export function expiredSessions(index: HistoryIndex, now: number): string[] {
    return Object.values(index).filter(m => now - m.lastActivityAt > RETENTION_MS).map(m => m.id);
}

const isReferenced = (s: Session, seq: number) => s.reviews.some(r => r.snapshotSeq === seq);

function touch(s: Session, now: number, language?: string, problem?: string): void {
    s.lastActivityAt = Math.max(s.lastActivityAt, now);
    if (language !== undefined && language !== '') {
        s.language = language;
    }

    if (problem !== undefined && problem.trim() !== '') {
        s.problem = problem;
    }
}

/**
Records the pad's code if it differs from the last recorded snapshot. Returns false when nothing changed.
*/
export function addSnapshot(s: Session, snap: Snapshot, {now, problem, caps = DEFAULT_CAPS}: RecordContext) {
    const last = s.snapshots.at(-1);
    // An empty pad that was merely opened does not start a session.
    if (last?.code === snap.code || (!last && snap.code.trim() === '')) {
        return false;
    }

    const at = snap.capturedAt > 0 ? snap.capturedAt : now;
    const entry: HistorySnapshot = {
        seq: s.nextSeq++, at, versionId: snap.versionId, code: snap.code,
    };
    if (last && at >= last.at && at - last.at < COALESCE_MS && !isReferenced(s, last.seq)) {
        s.snapshots[s.snapshots.length - 1] = entry;
    } else {
        s.snapshots.push(entry);
    }

    touch(s, now, snap.language, problem);
    enforceCaps(s, caps);
    return true;
}

function lastWithCode(s: Session, code: string): HistorySnapshot | undefined {
    for (let i = s.snapshots.length - 1; i >= 0; i--) {
        if (s.snapshots[i].code === code) {
            return s.snapshots[i];
        }
    }

    return undefined;
}

/**
Records a finished review and links it to the snapshot of the code it read, recording that snapshot if
it was coalesced away (or never seen) in the meantime. Returns false for a review already recorded.
*/
export function addReview(s: Session, review: Review, snap: Snapshot, {now, problem, caps = DEFAULT_CAPS}: RecordContext) {
    if (s.reviews.some(r => r.at === review.reviewedAt)) {
        return false;
    }

    const code = review.reviewedCode;
    let target = lastWithCode(s, code);
    if (!target) {
        const entry: HistorySnapshot = {
            seq: s.nextSeq++, at: snap.capturedAt > 0 ? snap.capturedAt : review.reviewedAt, versionId: review.reviewedVersionId, code,
        };
        const after = s.snapshots.findIndex(x => x.at > entry.at);
        s.snapshots.splice(after === -1 ? s.snapshots.length : after, 0, entry);
        target = entry;
    }

    s.reviews.push({
        at: review.reviewedAt,
        snapshotSeq: target.seq,
        score: review.score,
        ...(review.scale && {scale: review.scale}),
        ...(review.summary && {summary: review.summary}),
        ...(review.scoreRationale !== undefined && {scoreRationale: review.scoreRationale}),
        issues: review.issues,
        questions: review.questions,
        model: review.servedBy,
        ...(review.usage && {usage: review.usage}),
    });
    s.reviews.sort((a, b) => a.at - b.at);
    touch(s, Math.max(now, review.reviewedAt), snap.language, problem);
    enforceCaps(s, caps);
    return true;
}

/**
Drops `n` of the droppable snapshots (not first, not last, not reviewed), spread evenly over them.
*/
function thin(s: Session, n: number) {
    const last = s.snapshots.length - 1;
    const droppable = s.snapshots
        .map((x, i) => (i > 0 && i < last && !isReferenced(s, x.seq) ? i : -1))
        .filter(i => i !== -1);
    const count = Math.min(n, droppable.length);
    if (count <= 0) {
        return false;
    }

    const drop = new Set<number>();
    for (let k = 0; k < count; k++) {
        drop.add(droppable[Math.floor((k + 0.5) * droppable.length / count)]);
    }

    s.snapshots = s.snapshots.filter((_, i) => !drop.has(i));
    return true;
}

const codeChars = (s: Session) => s.snapshots.reduce((sum, x) => sum + x.code.length, 0);

export function enforceCaps(s: Session, caps = DEFAULT_CAPS): void {
    if (s.snapshots.length > caps.maxSnapshots) {
        thin(s, s.snapshots.length - caps.maxSnapshots);
    }

    // Each round drops a tenth of the snapshots until the session fits or only kept ones remain.
    while (codeChars(s) > caps.maxCodeChars && thin(s, Math.ceil(s.snapshots.length / 10))) {
        // Loop body intentionally empty
    }
}

export function metaOf(s: Session): SessionMeta {
    const last = s.reviews.at(-1);
    return {
        id: s.id,
        padUrl: s.padUrl,
        startedAt: s.startedAt,
        lastActivityAt: s.lastActivityAt,
        language: s.language,
        snapshotCount: s.snapshots.length,
        reviewCount: s.reviews.length,
        lastScore: last?.score ?? null,
        ...(last?.scale && {lastScale: last.scale}),
    };
}

export type TimelineEntry =
    | {kind: 'snapshot'; at: number; snapshot: HistorySnapshot; index: number; isReviewed: boolean; isFinal: boolean}
    | {kind: 'review'; at: number; review: HistoryReview; reviewed: HistorySnapshot | undefined};

/**
Snapshots and reviews in time order; a review comes after a snapshot taken at the same moment.
*/
export function timeline(s: Session): TimelineEntry[] {
    const reviewedSeqs = new Set(s.reviews.map(r => r.snapshotSeq));
    const bySeq = new Map(s.snapshots.map(x => [x.seq, x]));
    const last = s.snapshots.length - 1;
    const entries: TimelineEntry[] = [
        ...s.snapshots.map((snapshot, index) => ({
            kind: 'snapshot' as const, at: snapshot.at, snapshot, index, isReviewed: reviewedSeqs.has(snapshot.seq), isFinal: index === last,
        })),
        ...s.reviews.map(review => ({
            kind: 'review' as const, at: review.at, review, reviewed: bySeq.get(review.snapshotSeq),
        })),
    ];
    return entries.sort((a, b) => (a.at === b.at ? Number(a.kind === 'review') - Number(b.kind === 'review') : a.at - b.at));
}
