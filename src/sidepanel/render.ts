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
};

// Short labels so five steps fit side by side in a narrow panel; the full label is the step's tooltip.
const PHASE_LABEL: Record<Phase, {short: string; full: string}> = {
    sending: {short: 'Send', full: 'Sending code'},
    started: {short: 'Start', full: 'Model started'},
    thinking: {short: 'Think', full: 'Thinking'},
    writing: {short: 'Write', full: 'Writing review'},
    checking: {short: 'Check', full: 'Checking result'},
};

const elapsedText = (progress: NonNullable<PanelState['progress']>, now: number) =>
    `${Math.max(0, Math.floor((now - progress.phaseStartedAt) / 1000))}s`;

function renderProgress(progress: NonNullable<PanelState['progress']>, now: number): HTMLElement {
    const ol = element('ol', 'progress');
    ol.setAttribute('aria-label', 'Review progress');
    const currentIndex = PHASES.indexOf(progress.phase);
    for (const [index, phase] of PHASES.entries()) {
        let cls = '';
        if (index === currentIndex) {
            cls = 'current';
        } else if (index < currentIndex) {
            cls = progress.reached.includes(phase) ? 'done' : 'skipped';
        }

        const li = element('li', cls);
        li.title = PHASE_LABEL[phase].full;
        li.append(element('span', 'label', PHASE_LABEL[phase].short));
        if (cls === 'current') {
            li.setAttribute('aria-current', 'step');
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
const compactFormat = new Intl.NumberFormat('en-US', {notation: 'compact', maximumFractionDigits: 1});
const compact = (n: number) => compactFormat.format(n).replace('K', 'k');

const hasMoreThanReview = (usage: Usage, total: Usage | null): total is Usage =>
    total !== null && (['input', 'cached', 'output', 'reasoning'] as const).some(k => total[k] !== usage[k]);

/**
The full wording, shown as the usage line's tooltip.
*/
function usageTitle(usage: Usage, total: Usage | null): string {
    const part = (n: number, label: string, extra: number, extraLabel: string) =>
        `${number_(n)} ${label}${extra > 0 ? ` (${number_(extra)} ${extraLabel})` : ''}`;
    let text = `Tokens: ${part(usage.input, 'in', usage.cached, 'cached')} · ${part(usage.output, 'out', usage.reasoning, 'reasoning')}`;
    if (hasMoreThanReview(usage, total)) {
        text += ` · Session: ${number_(total.input)} in · ${number_(total.output)} out`;
    }

    return text;
}

/**
One short line: ↑ input ♻ cached · ↓ output 🧠 reasoning · Σ session totals.
*/
function usageText(usage: Usage, total: Usage | null): string {
    const part = (glyph: string, n: number, extraGlyph: string, extra: number) =>
        `${glyph}${compact(n)}${extra > 0 ? ` ${extraGlyph}${compact(extra)}` : ''}`;
    let text = `${part('↑', usage.input, '♻', usage.cached)} · ${part('↓', usage.output, '🧠', usage.reasoning)}`;
    if (hasMoreThanReview(usage, total)) {
        text += ` · Σ ↑${compact(total.input)} ↓${compact(total.output)}`;
    }

    return text;
}

function renderReview(review: Review, totalUsage: Usage | null, onReveal?: RenderOptions['onReveal']): HTMLElement {
    const wrap = element('div', 'review');
    wrap.append(element('div', 'score', `${review.score} / 6`));
    if (review.usage) {
        const line = element('div', 'meta usage', usageText(review.usage, totalUsage));
        line.title = usageTitle(review.usage, totalUsage);
        wrap.append(line);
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

export type RenderOptions = {onReveal?: (start: number, end: number) => void};

export function render(root: HTMLElement, state: PanelState, options: RenderOptions = {}): void {
    const nodes: HTMLElement[] = [];
    const message = STATUS_TEXT[state.status];
    if (message !== undefined && message !== '') {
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
The progress stepper lives in its own container (the panel's footer): filled while analyzing, empty otherwise.
*/
export function renderStepper(root: HTMLElement, state: PanelState, now = Date.now()): void {
    if (state.status === 'analyzing' && state.progress) {
        root.replaceChildren(renderProgress(state.progress, now));
    } else {
        root.replaceChildren();
    }
}

/**
The 1 s tick while analyzing: updates only the current step's elapsed text in the stepper container,
so the spinner and everything in the result survive (a full render replaces every node).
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
