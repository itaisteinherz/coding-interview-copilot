import type {ScoreScale} from '../shared/score.js';
import type {
    Issue,
    Question,
    ReviewSummary,
    Usage,
} from '../shared/types.js';

/**
One recorded state of the pad. `seq` is unique within its session and never reused, so reviews can point at it.
*/
export type HistorySnapshot = {seq: number; at: number; versionId: number; code: string};

export type HistoryReview = {
    at: number;
    /**
    The snapshot holding the exact code this review read.
    */
    snapshotSeq: number;
    score: number;
    /**
    Missing (1-6) on reviews recorded before the range was configurable.
    */
    scale?: ScoreScale;
    summary?: ReviewSummary;
    /**
    Free-text summary of reviews made before the bulleted summary existed.
    */
    scoreRationale?: string;
    issues: Issue[];
    questions: Question[];
    model: string;
    usage?: Usage;
};

/**
One interview: one pad, from the first time it is seen until it has been idle for two hours.
*/
export type Session = {
    id: string;
    padUrl: string;
    startedAt: number;
    lastActivityAt: number;
    language: string;
    problem: string;
    nextSeq: number;
    snapshots: HistorySnapshot[];
    reviews: HistoryReview[];
};

/**
What the session list shows; kept in one small index so the list never loads the sessions themselves.
*/
export type SessionMeta = {
    id: string;
    padUrl: string;
    startedAt: number;
    lastActivityAt: number;
    language: string;
    snapshotCount: number;
    reviewCount: number;
    lastScore: number | null;
    lastScale?: ScoreScale;
};

export type HistoryIndex = Record<string, SessionMeta>;
