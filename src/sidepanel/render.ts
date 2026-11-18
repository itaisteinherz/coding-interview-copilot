import type { Issue, PanelState, Review, Severity } from "../shared/types";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const STATUS_TEXT: Partial<Record<PanelState["status"], string>> = {
  empty: "Nothing to review yet",
  "no-pad": "Open a Rustpad tab",
  "no-editor": "Couldn't find the Rustpad editor on this page",
  analyzing: "Analyzing…",
};

function renderIssues(issues: Issue[]): HTMLElement | null {
  if (issues.length === 0) return null;
  const wrap = el("div", "issues");
  const groups: [string, Issue[]][] = [["Integrity", issues.filter((i) => i.category === "integrity")]];
  for (const sev of ["error", "warning", "info"] as Severity[]) {
    groups.push([sev, issues.filter((i) => i.category !== "integrity" && i.severity === sev)]);
  }
  for (const [label, list] of groups) {
    if (list.length === 0) continue;
    const g = el("section", `issue-group ${label === "Integrity" ? "integrity" : label}`);
    g.append(el("h3", undefined, label));
    for (const i of list) {
      const row = el("div", `issue ${i.severity}`);
      if (i.line !== null) row.append(el("span", "line", `L${i.line}`));
      row.append(el("span", "chip", i.category), el("span", "msg", i.message));
      g.append(row);
    }
    wrap.append(g);
  }
  return wrap;
}

function renderReview(review: Review): HTMLElement {
  const wrap = el("div", "review");
  wrap.append(el("div", "score", `${review.score} / 6`), el("p", "rationale", review.scoreRationale));
  wrap.append(
    el("div", "meta", `${review.servedBy} · v${review.reviewedVersionId} · ${new Date(review.reviewedAt).toLocaleTimeString()}`),
  );
  const issues = renderIssues(review.issues);
  if (issues) wrap.append(issues);
  if (review.questions.length > 0) {
    wrap.append(el("h2", undefined, "Questions to ask"));
    const ul = el("ul", "questions");
    for (const q of review.questions) {
      const li = el("li");
      const d = el("details");
      d.append(el("summary", undefined, "Why ask this?"), el("p", undefined, q.why));
      li.append(el("div", "q", q.question), d);
      ul.append(li);
    }
    wrap.append(ul);
  }
  return wrap;
}

export function render(root: HTMLElement, state: PanelState): void {
  const nodes: HTMLElement[] = [];
  const msg = STATUS_TEXT[state.status];
  if (msg) nodes.push(el("p", "status", msg));
  if (state.error) nodes.push(el("p", "error", state.error.message));
  if (state.stale && state.review && state.snapshot) {
    nodes.push(
      el("p", "stale", `Code changed since this review (v${state.review.reviewedVersionId} → v${state.snapshot.versionId})`),
    );
  }
  if (state.review) nodes.push(renderReview(state.review));
  root.replaceChildren(...nodes);
}

export type Controls = { analyze: HTMLButtonElement; problem: HTMLTextAreaElement };

export function syncControls(c: Controls, state: PanelState): void {
  c.analyze.disabled = state.status === "analyzing";
  if (c.problem.ownerDocument.activeElement !== c.problem && c.problem.value !== state.problem) {
    c.problem.value = state.problem;
  }
}
