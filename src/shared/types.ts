export type Snapshot = { code: string; language: string; versionId: number; capturedAt: number };
export type Severity = "error" | "warning" | "info";
export type IssueCategory = "syntax" | "bug" | "smell" | "complexity" | "style" | "integrity";
export type Issue = { line: number | null; severity: Severity; category: IssueCategory; message: string };
export type Question = { question: string; why: string; lines: number[] };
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
  | { source: "rustpad-copilot-bridge"; type: "snapshot"; snapshot: Snapshot }
  | { source: "rustpad-copilot-bridge"; type: "no-editor" };
export type RelayMessage = { kind: "snapshot"; snapshot: Snapshot } | { kind: "no-editor" };
