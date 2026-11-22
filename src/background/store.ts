import type {ReviewContext, ReviewError} from '../review/client.js';
import type {Pack} from '../shared/pack.js';
import {
    PHASES,
    type PanelState,
    type Phase,
    type Review,
    type Snapshot,
    type TimelineEntry,
    type Usage,
} from '../shared/types.js';
import {
    changeText,
    diffReviews,
    isSameQuestion,
    type ReviewDiff,
} from '../shared/review-diff.js';
import {bandOf, scaleOf} from '../shared/score.js';

/**
Timeline entries kept per tab (the newest review included); older ones are dropped, the review count goes on.
*/
export const MAX_TIMELINE = 20;

type Tab = {
    snapshot: Snapshot | null;
    noEditor: boolean;
    review: Review | null;
    error: ReviewError | null;
    problem: string;
    startedId: number;
    finishedId: number;
    progress: PanelState['progress'];
    totalUsage: Usage;
    timeline: TimelineEntry[];
    reviewCount: number;
    changes: ReviewDiff | null;
    asked: string[];
    padUrl: string | null;
    /**
    The question pack chosen for this tab's pad; resolved against the stored packs when read.
    */
    packId: string | null;
    clockStartedAt: number | null;
    /**
    Set when a side panel first subscribed to this tab; only then is its code reviewed automatically or recorded.
    */
    isArmed: boolean;
    /**
    When each in-flight request started, for the review's duration.
    */
    starts: Map<number, number>;
};

/**
What survives a service-worker restart. Never includes an in-flight request or the problem text (stored separately).
*/
export type PersistedTab = {
    snapshot: Snapshot | null;
    noEditor: boolean;
    review: Review | null;
    error: ReviewError | null;
    totalUsage?: Usage;
    timeline?: TimelineEntry[];
    reviewCount?: number;
    changes?: ReviewDiff | null;
    asked?: string[];
    padUrl?: string | null;
    packId?: string | null;
    clockStartedAt?: number | null;
    // A record without it (one the tests write by hand) counts as not armed.
    isArmed?: boolean;
};

const noUsage = (): Usage => ({
    input: 0, cached: 0, output: 0, reasoning: 0,
});

function entryOf(r: Review, seq: number, change: string, durationMs?: number): TimelineEntry {
    return {
        seq,
        reviewedAt: r.reviewedAt,
        score: r.score,
        ...(r.scale && {scale: r.scale}),
        band: bandOf(r.score, scaleOf(r)),
        ...(durationMs !== undefined && {durationMs}),
        issues: r.issues.map(({line, endLine, category, message}) => ({
            line, endLine, category, message,
        })),
        questions: r.questions.map(q => q.question),
        change,
    };
}

/**
True when `r` is a review of the code in `s`: the same version, or the same text under a newer version (e.g. an edit undone).
*/
export function isReviewOf(r: Review, s: Snapshot): boolean {
    return r.reviewedVersionId === s.versionId || r.reviewedCode === s.code;
}

export class TabStore {
    private readonly tabs = new Map<number, Tab>();

    /**
  Adds `r` to the timeline and compares it with the review it replaces. Ticks carry over to matching questions.
  */
    private recordReview(t: Tab, r: Review, durationMs?: number): void {
        const previous = t.review;
        t.changes = previous ? diffReviews(previous, r) : null;
        t.reviewCount = Math.max(t.reviewCount, t.timeline.at(-1)?.seq ?? 0) + 1;
        t.timeline = [...t.timeline, entryOf(r, t.reviewCount, changeText(t.changes, r.issues.length), durationMs)].slice(-MAX_TIMELINE);
        const {asked} = t;
        t.asked = r.questions.map(q => q.question).filter(q => asked.some(a => isSameQuestion(a, q)));
    }

    private fresh(): Tab {
        return {
            snapshot: null,
            noEditor: false,
            review: null,
            error: null,
            problem: '',
            startedId: 0,
            finishedId: 0,
            progress: null,
            totalUsage: noUsage(),
            timeline: [],
            reviewCount: 0,
            changes: null,
            asked: [],
            padUrl: null,
            packId: null,
            clockStartedAt: null,
            isArmed: false,
            starts: new Map(),
        };
    }

    private tab(tabId: number): Tab {
        let t = this.tabs.get(tabId);
        if (!t) {
            t = this.fresh();
            this.tabs.set(tabId, t);
        }

        return t;
    }

    serialize(tabId: number): PersistedTab | undefined {
        const t = this.tabs.get(tabId);
        return t && {
            snapshot: t.snapshot,
            noEditor: t.noEditor,
            review: t.review,
            error: t.error,
            totalUsage: t.totalUsage,
            timeline: t.timeline,
            reviewCount: t.reviewCount,
            changes: t.changes,
            asked: t.asked,
            padUrl: t.padUrl,
            packId: t.packId,
            clockStartedAt: t.clockStartedAt,
            isArmed: t.isArmed,
        };
    }

    /**
  Restores a persisted record into a tab the store does not know yet; request counters start fresh.
  */
    hydrate(tabId: number, rec: PersistedTab): void {
        if (this.tabs.has(tabId)) {
            return;
        }

        const timeline = rec.timeline ?? [];
        this.tabs.set(tabId, {
            ...this.fresh(),
            snapshot: rec.snapshot,
            noEditor: rec.noEditor,
            review: rec.review,
            error: rec.error,
            totalUsage: {...noUsage(), ...rec.totalUsage},
            timeline,
            reviewCount: Math.max(rec.reviewCount ?? 0, timeline.at(-1)?.seq ?? 0),
            changes: rec.changes ?? null,
            asked: Array.isArray(rec.asked) ? rec.asked : [],
            padUrl: rec.padUrl ?? null,
            packId: rec.packId ?? null,
            clockStartedAt: rec.clockStartedAt ?? null,
            isArmed: rec.isArmed === true,
        });
    }

    /**
  Marks the tab as one the copilot was opened on; true only the first time.
  */
    arm(tabId: number): boolean {
        const t = this.tab(tabId);
        const wasArmed = t.isArmed;
        t.isArmed = true;
        return !wasArmed;
    }

    isArmed(tabId: number): boolean {
        return this.tabs.get(tabId)?.isArmed ?? false;
    }

    ids(): number[] {
        return [...this.tabs.keys()];
    }

    has(tabId: number): boolean {
        return this.tabs.has(tabId);
    }

    onSnapshot(tabId: number, s: Snapshot, padUrl?: string): void {
        const t = this.tab(tabId);
        t.snapshot = s;
        t.noEditor = false;
        if (padUrl !== undefined && padUrl !== '') {
            t.padUrl = padUrl;
        }
    }

    onNoEditor(tabId: number): void {
        this.tab(tabId).noEditor = true;
    }

    beginAnalysis(
        tabId: number,
        now = Date.now(),
    ): {requestId: number; snapshot: Snapshot; ctx: Omit<ReviewContext, 'pack'>} | {skip: 'empty' | 'no-snapshot'} {
        const t = this.tab(tabId);
        if (!t.snapshot) {
            return {skip: 'no-snapshot'};
        }

        if (t.snapshot.code.trim() === '') {
            return {skip: 'empty'};
        }

        const requestId = ++t.startedId;
        t.starts.set(requestId, now);
        t.clockStartedAt ??= now; // The interview clock counts from the first review
        t.error = null;
        t.progress = {
            phase: 'sending', reached: ['sending'], phaseStartedAt: now, startedAt: now,
        };
        return {
            requestId,
            snapshot: t.snapshot,
            ctx: {problem: t.problem, previousQuestions: t.review?.questions.map(q => q.question) ?? []},
        };
    }

    /**
  Advances the in-flight request to a later phase; false for a stale request or a phase not after the current one.
  */
    setPhase(tabId: number, requestId: number, phase: Phase, now: number): boolean {
        const t = this.tabs.get(tabId);
        if (!t?.progress || requestId !== t.startedId || t.startedId <= t.finishedId || (PHASES.indexOf(phase) <= PHASES.indexOf(t.progress.phase))) {
            return false;
        }

        t.progress = {
            ...t.progress, phase, reached: [...t.progress.reached, phase], phaseStartedAt: now,
        };
        return true;
    }

    /**
  Returns false when the result is dropped because a newer request already finished.
  */
    finishAnalysis(tabId: number, requestId: number, r: Review | ReviewError, now = Date.now()): boolean {
        const t = this.tabs.get(tabId);
        const startedAt = t?.starts.get(requestId);
        t?.starts.delete(requestId);
        if (!t || requestId <= t.finishedId) {
            return false;
        }

        t.finishedId = requestId;
        if (requestId === t.startedId) {
            t.progress = null; // An older request finishing must not wipe a newer one's progress
        }

        if ('kind' in r) {
            t.error = r;
        } else {
            this.recordReview(t, r, startedAt === undefined ? undefined : Math.max(0, now - startedAt));
            t.review = r;
            if (r.usage) {
                t.totalUsage = {
                    input: t.totalUsage.input + r.usage.input,
                    cached: t.totalUsage.cached + r.usage.cached,
                    output: t.totalUsage.output + r.usage.output,
                    reasoning: t.totalUsage.reasoning + r.usage.reasoning,
                };
            }

            t.error = null;
        }

        return true;
    }

    /**
  Ticks or unticks one of the shown review's questions; false when the review has no such question.
  */
    setAsked(tabId: number, question: string, isAsked: boolean): boolean {
        const t = this.tabs.get(tabId);
        if (!t?.review?.questions.some(q => q.question === question)) {
            return false;
        }

        const others = t.asked.filter(q => q !== question);
        t.asked = isAsked ? [...others, question] : others;
        return true;
    }

    setProblem(tabId: number, text: string): void {
        this.tab(tabId).problem = text;
    }

    setPack(tabId: number, packId: string | null): void {
        this.tab(tabId).packId = packId;
    }

    packId(tabId: number): string | null {
        return this.tabs.get(tabId)?.packId ?? null;
    }

    /**
  The fields the worker reads on its own, without building a panel state; a tab not in the store reads as fresh.
  */
    peek(tabId: number): Readonly<Pick<Tab, 'padUrl' | 'problem' | 'snapshot' | 'review'>> & {isAnalyzing: boolean} {
        const t = this.tabs.get(tabId) ?? this.fresh();
        return {
            padUrl: t.padUrl,
            problem: t.problem,
            snapshot: t.snapshot,
            review: t.review,
            // As state()'s 'analyzing' status: an editor, a snapshot and a review in flight.
            isAnalyzing: !t.noEditor && t.snapshot !== null && t.startedId > t.finishedId,
        };
    }

    /**
  The tab moved to another pad: its interview clock waits for that pad's first review.
  */
    resetClock(tabId: number): void {
        this.tab(tabId).clockStartedAt = null;
    }

    /**
  Another question on this tab: its reviews, ticks, usage and clock belong to the old one. A review still
  running is dropped when it finishes (its request id is no longer newer than the finished one).
  */
    resetForQuestion(tabId: number): void {
        const t = this.tabs.get(tabId);
        if (!t) {
            return;
        }

        Object.assign(t, {
            review: null,
            error: null,
            timeline: [],
            reviewCount: 0,
            changes: null,
            asked: [],
            totalUsage: noUsage(),
            clockStartedAt: null,
            progress: null,
            finishedId: t.startedId,
        });
        t.starts.clear();
    }

    drop(tabId: number): void {
        this.tabs.delete(tabId);
    }

    /**
  `packs` are the stored packs: a pack id that is not among them (deleted) reads as no pack.
  */
    state(tabId: number, packs: Pack[]): PanelState {
        const t = this.tabs.get(tabId) ?? this.fresh();
        let status: PanelState['status'];
        if (t.noEditor) {
            status = 'no-editor';
        } else if (!t.snapshot) {
            status = 'no-pad';
        } else if (t.startedId > t.finishedId) {
            status = 'analyzing';
        } else if (t.snapshot.code.trim() === '') {
            status = 'empty';
        } else if (t.error) {
            status = 'error';
        } else {
            status = 'ready';
        }

        return {
            status,
            snapshot: t.snapshot,
            review: t.review,
            error: t.error,
            stale: t.review !== null && t.snapshot !== null && !isReviewOf(t.review, t.snapshot),
            problem: t.problem,
            totalUsage: Object.values(t.totalUsage).some(n => n > 0) ? {...t.totalUsage} : null,
            progress: status === 'analyzing' ? t.progress : null,
            timeline: [...t.timeline],
            changes: t.changes,
            asked: [...t.asked],
            padUrl: t.padUrl,
            pack: packs.find(p => p.id === t.packId) ?? null,
            clockStartedAt: t.clockStartedAt,
        };
    }
}
