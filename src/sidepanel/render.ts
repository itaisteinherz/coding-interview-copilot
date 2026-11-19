import {
    PHASES,
    type Issue,
    type PanelState,
    type Phase,
    type Review,
    type Severity,
    type Usage,
} from '../shared/types.js';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (cls !== undefined && cls !== '') {
        node.className = cls;
    }

    if (text !== undefined) {
        node.textContent = text;
    }

    return node;
}

const STATUS_TEXT: Partial<Record<PanelState['status'], string>> = {
    empty: 'Nothing to review yet',
    'no-pad': 'No Rustpad pad detected in this tab. Open one on rustpad.io (or an origin added in the options); if it is already open, reload the tab.',
    'no-editor': 'Couldn\'t find the Rustpad editor on this page',
    analyzing: 'Analyzing…',
};

const PHASE_LABEL: Record<Phase, string> = {
    sending: 'Sending code',
    started: 'Model started',
    thinking: 'Thinking',
    writing: 'Writing review',
    checking: 'Checking result',
};

const elapsedText = (progress: NonNullable<PanelState['progress']>, now: number) =>
    `${Math.max(0, Math.floor((now - progress.phaseStartedAt) / 1000))}s`;

function renderProgress(progress: NonNullable<PanelState['progress']>, now: number): HTMLElement {
    const ol = element('ol', 'progress');
    const currentIndex = PHASES.indexOf(progress.phase);
    for (const [index, phase] of PHASES.entries()) {
        let cls = '';
        if (index === currentIndex) {
            cls = 'current';
        } else if (index < currentIndex) {
            cls = progress.reached.includes(phase) ? 'done' : 'skipped';
        }

        const li = element('li', cls, PHASE_LABEL[phase]);
        if (cls === 'current') {
            li.append(element('span', 'elapsed', elapsedText(progress, now)));
        }

        ol.append(li);
    }

    return ol;
}

function renderIssues(issues: Issue[], onReveal?: RenderOptions['onReveal']): HTMLElement | null {
    if (issues.length === 0) {
        return null;
    }

    const wrap = element('div', 'issues');
    const groups: Array<[string, Issue[]]> = [['Integrity', issues.filter(i => i.category === 'integrity')]];
    for (const sev of ['error', 'warning', 'info'] as Severity[]) {
        groups.push([sev, issues.filter(i => i.category !== 'integrity' && i.severity === sev)]);
    }

    for (const [label, list] of groups) {
        if (list.length === 0) {
            continue;
        }

        const g = element('section', `issue-group ${label === 'Integrity' ? 'integrity' : label}`);
        g.append(element('h3', undefined, label));
        for (const i of list) {
            const row = element('div', `issue ${i.severity}`);
            if (i.line !== null) {
                const end = i.endLine ?? null;
                row.append(element('span', 'line', end !== null && end > i.line ? `L${i.line}–${end}` : `L${i.line}`));
            }

            const {line} = i;
            if (line !== null && onReveal) {
                const reveal = () => {
                    onReveal(line, i.endLine ?? line);
                };

                row.setAttribute('role', 'button');
                row.tabIndex = 0;
                row.addEventListener('click', reveal);
                row.addEventListener('keydown', event => {
                    if (event.key !== 'Enter' && event.key !== ' ') {
                        return;
                    }

                    event.preventDefault();
                    reveal();
                });
            }

            row.append(element('span', 'chip', i.category), element('span', 'msg', i.message));
            g.append(row);
        }

        wrap.append(g);
    }

    return wrap;
}

const number_ = (n: number) => n.toLocaleString('en-US');

function usageText(usage: Usage, total: Usage | null): string {
    const part = (n: number, label: string, extra: number, extraLabel: string) =>
        `${number_(n)} ${label}${extra > 0 ? ` (${number_(extra)} ${extraLabel})` : ''}`;
    let text = `Tokens: ${part(usage.input, 'in', usage.cached, 'cached')} · ${part(usage.output, 'out', usage.reasoning, 'reasoning')}`;
    if (total && (['input', 'cached', 'output', 'reasoning'] as const).some(k => total[k] !== usage[k])) {
        text += ` · Session: ${number_(total.input)} in · ${number_(total.output)} out`;
    }

    return text;
}

function renderReview(review: Review, totalUsage: Usage | null, onReveal?: RenderOptions['onReveal']): HTMLElement {
    const wrap = element('div', 'review');
    wrap.append(element('div', 'score', `${review.score} / 6`));
    if (review.usage) {
        wrap.append(element('div', 'meta usage', usageText(review.usage, totalUsage)));
    }

    wrap.append(element('p', 'rationale', review.scoreRationale));
    wrap.append(
        element('div', 'meta', `${review.servedBy} · v${review.reviewedVersionId} · ${new Date(review.reviewedAt).toLocaleTimeString()}`),
    );
    // A review persisted before highlights existed has no reviewedCode: nothing to map its lines onto.
    const issues = renderIssues(review.issues, typeof review.reviewedCode === 'string' ? onReveal : undefined);
    if (issues) {
        wrap.append(issues);
    }

    if (review.questions.length > 0) {
        wrap.append(element('h2', undefined, 'Questions to ask'));
        const ul = element('ul', 'questions');
        for (const q of review.questions) {
            const li = element('li');
            const d = element('details');
            d.append(element('summary', undefined, 'Why ask this?'), element('p', undefined, q.why));
            li.append(element('div', 'q', q.question), d);
            ul.append(li);
        }

        wrap.append(ul);
    }

    return wrap;
}

export type RenderOptions = {now?: number; onReveal?: (start: number, end: number) => void};

export function render(root: HTMLElement, state: PanelState, options: RenderOptions = {}): void {
    const nodes: HTMLElement[] = [];
    const message = STATUS_TEXT[state.status];
    if (state.status === 'analyzing' && state.progress) {
        nodes.push(renderProgress(state.progress, options.now ?? Date.now()));
    } else if (message !== undefined && message !== '') {
        nodes.push(element('p', 'status', message));
    }

    if (state.error) {
        nodes.push(element('p', 'error', state.error.message));
    }

    if (state.stale && state.review && state.snapshot) {
        nodes.push(
            element('p', 'stale', `Code changed since this review (v${state.review.reviewedVersionId} → v${state.snapshot.versionId})`),
        );
    }

    if (state.review) {
        nodes.push(renderReview(state.review, state.totalUsage, options.onReveal));
    }

    root.replaceChildren(...nodes);
}

/**
The 1 s tick while analyzing: updates only the current step's elapsed text, so open details,
focus, selection, the spinner and clicks in progress survive (a full render replaces every node).
*/
export function tickElapsed(root: HTMLElement, state: PanelState, now = Date.now()): void {
    const span = root.querySelector(':scope > ol.progress > li.current > span.elapsed');
    if (!span || !state.progress || state.status !== 'analyzing') {
        return;
    }

    const text = elapsedText(state.progress, now);
    if (span.textContent !== text) {
        span.textContent = text;
    }
}

export type Controls = {analyze: HTMLButtonElement; problem: HTMLTextAreaElement};

export function syncControls(c: Controls, state: PanelState): void {
    c.analyze.disabled = ['analyzing', 'no-pad', 'no-editor'].includes(state.status);
    if (c.problem.ownerDocument.activeElement !== c.problem && c.problem.value !== state.problem) {
        c.problem.value = state.problem;
    }
}
