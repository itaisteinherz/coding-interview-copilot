import type {Pack} from './pack.js';
import type {ReviewDiff} from './review-diff.js';
import type {Band, ScoreScale} from './score.js';

export type ReviewError = {
    kind: 'no-key' | 'auth' | 'rate-limit' | 'network' | 'bad-model' | 'refusal' | 'incomplete' | 'bad-output' | 'too-large';
    message: string;
};

export type Snapshot = {code: string; language: string; versionId: number; capturedAt: number};
export type Severity = 'error' | 'warning' | 'info';
export type IssueCategory = 'syntax' | 'bug' | 'smell' | 'complexity' | 'style' | 'integrity';
export type Issue = {line: number | null; endLine: number | null; severity: Severity; category: IssueCategory; message: string};
export type Question = {question: string; why: string; lines: number[]};
export type Usage = {input: number; cached: number; output: number; reasoning: number};
/**
The labelled points at the top of a review, one short sentence each.
*/
export type ReviewSummary = {overall: string; strengths: string; weaknesses: string; complexity: string};
/**
The summary's points in display order, with their labels.
*/
export const SUMMARY_LABELS: ReadonlyArray<[keyof ReviewSummary, string]> = [
    ['overall', 'Overall'], ['strengths', 'Strengths'], ['weaknesses', 'Issues'], ['complexity', 'Complexity'],
];
export type Review = {
    score: number;
    /**
    The range the score is out of, stamped at review time.
    */
    scale: ScoreScale;
    summary: ReviewSummary;
    changeSummary?: string;
    issues: Issue[];
    questions: Question[];
    reviewedCode: string;
    reviewedVersionId: number;
    reviewedAt: number;
    servedBy: string;
    usage?: Usage;
};
export type BridgeMessage =
    | {source: 'coding-interview-copilot-bridge'; type: 'snapshot'; snapshot: Snapshot}
    | {source: 'coding-interview-copilot-bridge'; type: 'no-editor'};
export type Phase = 'sending' | 'started' | 'thinking' | 'writing' | 'checking';
export const PHASES: readonly Phase[] = ['sending', 'started', 'thinking', 'writing', 'checking'];
export type HighlightItem = {start: number; end: number; severity: Severity; category: IssueCategory; message: string};
/**
`reviewedAt` identifies the review: a reveal's or hover's lines refer to the review it names, and the bridge
ignores one whose `reviewedAt` differs from the highlights it holds. A hover with `start: null` clears.
*/
export type WorkerToTab =
    | {kind: 'highlights'; reviewedCode: string; reviewedAt: number; items: HighlightItem[]}
    | {kind: 'reveal'; reviewedAt: number; start: number; end: number}
    | {kind: 'hover'; reviewedAt: number; start: number; end: number}
    | {kind: 'hover'; reviewedAt: number; start: null};
/**
Relay -> bridge: "send me the current state" (a freshly injected relay missed the bridge's first post),
or a forwarded WorkerToTab command.
*/
export type RelayRequest =
    | {source: 'coding-interview-copilot-relay'; type: 'resync'}
    | {source: 'coding-interview-copilot-relay'; type: 'highlights'; reviewedCode: string; reviewedAt: number; items: HighlightItem[]}
    | {source: 'coding-interview-copilot-relay'; type: 'reveal'; reviewedAt: number; start: number; end: number}
    | {source: 'coding-interview-copilot-relay'; type: 'hover'; reviewedAt: number; start: number; end: number}
    | {source: 'coding-interview-copilot-relay'; type: 'hover'; reviewedAt: number; start: null};
export type RelayMessage = {kind: 'snapshot'; snapshot: Snapshot} | {kind: 'no-editor'} | {kind: 'hello'};

/**
What the panel's timeline keeps of each review in a tab (the newest one included): enough to draw the sparkline,
the score change and one line per earlier review.
*/
export type TimelineEntry = {
    /**
    1 for the tab's first review; keeps counting past the timeline cap.
    */
    seq: number;
    reviewedAt: number;
    score: number;
    scale: ScoreScale;
    band: Band;
    durationMs?: number;
    /**
    Generated locally from the issue diff against the entry before it, e.g. "1 fixed, 1 new".
    */
    change: string;
};

export type PanelState = {
    status: 'no-pad' | 'no-editor' | 'empty' | 'ready' | 'analyzing' | 'error';
    snapshot: Snapshot | null;
    review: Review | null;
    error: ReviewError | null;
    stale: boolean;
    /**
    Set by the worker. 'on': Auto-analyze reviews changed code by itself, so the panel needs no Re-analyze prompt.
    'backed-off': it is on, but the current code's review failed, so it waits for the next change.
    */
    auto?: 'off' | 'on' | 'backed-off';
    problem: string;
    /**
    Summed over this tab's successful reviews; null until one reports usage.
    */
    totalUsage: Usage | null;
    /**
    Null unless analyzing; `reached` lists every phase accepted so far, in order. `isAuto`: Auto-analyze started it.
    */
    progress: {phase: Phase; reached: Phase[]; phaseStartedAt: number; startedAt: number; isAuto?: boolean} | null;
    /**
    This tab's reviews, oldest first, the shown review last (capped). Empty before the first review.
    */
    timeline: TimelineEntry[];
    /**
    The shown review against the one before it; null for a first review.
    */
    changes: ReviewDiff | null;
    /**
    Questions of the shown review the interviewer ticked as asked (their exact text).
    */
    asked: string[];
    /**
    The pad's URL as last reported by the tab, to open its session in History.
    */
    padUrl: string | null;
    /**
    The question pack selected for this tab's pad; null for none, or one deleted from storage.
    */
    pack: Pack | null;
    /**
    When this tab's first review on its pad started (the interview clock); null before it.
    */
    clockStartedAt: number | null;
};
export type PanelToWorker =
    | {kind: 'subscribe'; tabId: number}
    | {kind: 'analyze'}
    | {kind: 'set-problem'; text: string}
    | {kind: 'set-pack'; packId: string | null}
    | {kind: 'reveal'; start: number; end: number}
    // Panel row under the pointer or keyboard focus; start null clears. Local highlight only, never a scroll.
    | {kind: 'hover'; start: number; end: number}
    | {kind: 'hover'; start: null}
    // Tick (or untick) one of the shown review's questions as asked.
    | {kind: 'ask'; question: string; asked: boolean}
    | {kind: 'ping'};
export type WorkerToPanel = {kind: 'state'; state: PanelState};
