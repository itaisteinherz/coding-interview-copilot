import type {ReviewError} from '../review/client.js';

export type Snapshot = {code: string; language: string; versionId: number; capturedAt: number};
export type Severity = 'error' | 'warning' | 'info';
export type IssueCategory = 'syntax' | 'bug' | 'smell' | 'complexity' | 'style' | 'integrity';
export type Issue = {line: number | null; severity: Severity; category: IssueCategory; message: string};
export type Question = {question: string; why: string; lines: number[]};
export type Review = {
    score: number;
    scoreRationale: string;
    issues: Issue[];
    questions: Question[];
    reviewedVersionId: number;
    reviewedAt: number;
    servedBy: string;
};
export type BridgeMessage =
    | {source: 'coding-interview-copilot-bridge'; type: 'snapshot'; snapshot: Snapshot}
    | {source: 'coding-interview-copilot-bridge'; type: 'no-editor'};
/**
Relay -> bridge: "send me the current state" (a freshly injected relay missed the bridge's first post).
*/
export type RelayRequest = {source: 'coding-interview-copilot-relay'; type: 'resync'};
export type RelayMessage = {kind: 'snapshot'; snapshot: Snapshot} | {kind: 'no-editor'};

export type PanelState = {
    status: 'no-pad' | 'no-editor' | 'empty' | 'ready' | 'analyzing' | 'error';
    snapshot: Snapshot | null;
    review: Review | null;
    error: ReviewError | null;
    stale: boolean;
    problem: string;
};
export type PanelToWorker =
    | {kind: 'subscribe'; tabId: number}
    | {kind: 'analyze'}
    | {kind: 'set-problem'; text: string}
    | {kind: 'set-auto'; enabled: boolean}
    | {kind: 'ping'};
export type WorkerToPanel = {kind: 'state'; state: PanelState};
