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
    Absent on pre-v0.6.0 stored reviews written before score ranges were configurable.
    */
    scale?: ScoreScale;
    /**
    Structured four-point summary; pre-v0.6.0 stored reviews may hold a plain string.
    */
    summary: ReviewSummary | string;
    changeSummary?: string;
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
    /**
    The last review's score and its range; null before the first review. Stored in the index, so rows
    written before ranges were configurable have no lastScale: they show no score.
    */
    lastScore: number | null;
    lastScale?: ScoreScale;
};

export type HistoryIndex = Record<string, SessionMeta>;
