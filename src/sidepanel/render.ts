import {
    PHASES,
    type Issue,
    type PanelState,
    type Phase,
    type Review,
    type ReviewSummary,
    type Severity,
    type Usage,
} from '../shared/types.js';
import type {ReviewError} from '../review/client.js';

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

/**
Model text with `backtick` spans as <code>; built with DOM nodes only, never parsed as HTML.
*/
function richText<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string | undefined, text: string): HTMLElementTagNameMap[K] {
    const node = element(tag, cls);
    for (const [index, part] of text.split(/`(?<code>[^`]+)`/u).entries()) {
        if (index % 2 === 1) {
            node.append(element('code', undefined, part));
        } else if (part !== '') {
            node.append(part);
        }
    }

    return node;
}

const STATUS_TEXT: Partial<Record<PanelState['status'], [text: string, hint?: string]>> = {
    empty: ['The pad is empty. Analyze becomes available once the candidate writes code.'],
    'no-pad': ['Open a Rustpad pad in this tab to start.', 'Pad already open? Reload the tab. Self-hosted Rustpad? Add its origin in Options.'],
    'no-editor': ['Couldn\'t find the Rustpad editor on this page.', 'Reload the tab once the pad has loaded.'],
};

type Action = 'options' | 'retry';
const ERROR_TEXT: Record<ReviewError['kind'], [headline: string, action?: Action]> = {
    'no-key': ['No API key set', 'options'],
    auth: ['API key rejected', 'options'],
    'bad-model': ['Model settings not accepted', 'options'],
    'rate-limit': ['Provider rate limit reached', 'retry'],
    network: ['Couldn\'t reach the provider', 'retry'],
    incomplete: ['The review was cut off', 'retry'],
    'bad-output': ['The model returned an unusable review', 'retry'],
    refusal: ['The model declined to review'],
    'too-large': ['Code too long to review'],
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

type Kind = Severity | 'integrity';
const kindOf = (i: Issue): Kind => (i.category === 'integrity' ? 'integrity' : i.severity);
const KIND_LABEL: Record<Kind, string> = {
    integrity: 'Integrity', error: 'Error', warning: 'Warning', info: 'Info',
};
// Sections in the panel: integrity first. The summary line counts severities first.
const SECTION_ORDER: Kind[] = ['integrity', 'error', 'warning', 'info'];
const SUMMARY_ORDER: Kind[] = ['error', 'warning', 'info', 'integrity'];

const rangeText = (start: number, end: number) => (end > start ? `L${start}–${end}` : `L${start}`);
const revealTitle = (start: number, end: number) => `Show ${rangeText(start, end)} in editor`;

/**
Keyboard focus only: a row focused by a click shouldn't stay highlighted once the pointer leaves it.
*/
function isKeyboardFocus(node: HTMLElement): boolean {
    try {
        return node.matches(':focus-visible');
    } catch {
        return true; // Selector unsupported: treat any focus as keyboard focus
    }
}

/**
Reports `start..end` to `onHover` while the pointer is over `node` or it has keyboard focus (null when that ends).
*/
function makeHovering(node: HTMLElement, start: number, end: number, onHover: Hover): void {
    const lines = {start, end};
    node.addEventListener('mouseenter', () => {
        onHover('pointer', lines);
    });
    node.addEventListener('mouseleave', () => {
        onHover('pointer', null);
    });
    node.addEventListener('focus', () => {
        if (isKeyboardFocus(node)) {
            onHover('focus', lines);
        }
    });
    node.addEventListener('blur', () => {
        onHover('focus', null);
    });
}

/**
Makes `node` reveal `start..end` in the editor on click, Enter or Space (Space doesn't scroll the panel),
and highlight it there while hovered or focused.
*/
function makeRevealing(node: HTMLElement, start: number, end: number, {onReveal, onHover}: Jump): void {
    if (onHover) {
        makeHovering(node, start, end, onHover);
    }

    const reveal = () => {
        onReveal(start, end);
    };

    node.title = revealTitle(start, end);
    node.addEventListener('click', reveal);
    node.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') {
            return;
        }

        event.preventDefault();
        reveal();
    });
}

function renderIssueRow(i: Issue, kind: Kind, jump?: Jump): HTMLElement {
    const row = element('div', `issue sev-${kind}`);
    const end = i.line === null ? null : Math.max(i.endLine ?? i.line, i.line);
    row.append(element('span', 'line', i.line === null ? '—' : rangeText(i.line, end!)));
    const message = richText('span', 'msg', i.message);
    // The chip adds nothing under a heading that already names it ("integrity" under "Integrity").
    if (i.category !== kind) {
        message.append(' ', element('span', 'chip', i.category));
    }

    row.append(message);
    if (jump && i.line !== null) {
        row.setAttribute('role', 'button');
        row.tabIndex = 0;
        makeRevealing(row, i.line, end!, jump);
    }

    return row;
}

function renderIssues(issues: Issue[], collapsed: Set<string>, jump?: Jump): HTMLElement | null {
    if (issues.length === 0) {
        return null;
    }

    const wrap = element('div', 'issues');
    for (const kind of SECTION_ORDER) {
        const list = issues.filter(i => kindOf(i) === kind);
        if (list.length === 0) {
            continue;
        }

        const g = element('details', `issue-group ${kind}`);
        g.dataset.group = kind;
        g.open = !collapsed.has(kind);
        const summary = element('summary');
        summary.append(element('h3', undefined, `${KIND_LABEL[kind]} (${list.length})`));
        g.append(summary, ...list.map(i => renderIssueRow(i, kind, jump)));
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
One short line: ↑ input ↺ cached · ↓ output ∴ reasoning · Σ session totals.
Plain symbols, not emoji, so it renders in any font and in screen recordings.
*/
function usageText(usage: Usage, total: Usage | null): string {
    const part = (glyph: string, n: number, extraGlyph: string, extra: number) =>
        `${glyph}${compact(n)}${extra > 0 ? ` ${extraGlyph}${compact(extra)}` : ''}`;
    let text = `${part('↑', usage.input, '↺', usage.cached)} · ${part('↓', usage.output, '∴', usage.reasoning)}`;
    if (hasMoreThanReview(usage, total)) {
        text += ` · Σ ↑${compact(total.input)} ↓${compact(total.output)}`;
    }

    return text;
}

type Band = 'weak' | 'mixed' | 'solid' | 'strong';
const bandOf = (score: number): Band => {
    if (score <= 2) {
        return 'weak';
    }

    if (score <= 3.5) {
        return 'mixed';
    }

    return score <= 4.5 ? 'solid' : 'strong';
};

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const KIND_COUNT: Record<Kind, (n: number) => string> = {
    error: n => plural(n, 'error'),
    warning: n => plural(n, 'warning'),
    info: n => `${n} info`,
    integrity: n => `${n} integrity`,
};

/**
The summary's parts in order: [section key, text]. Zero counts are left out.
*/
function summaryParts(review: Review): Array<[string, string]> {
    const parts: Array<[string, string]> = [];
    for (const kind of SUMMARY_ORDER) {
        const n = review.issues.filter(i => kindOf(i) === kind).length;
        if (n > 0) {
            parts.push([kind, KIND_COUNT[kind](n)]);
        }
    }

    if (review.questions.length > 0) {
        parts.push(['questions', plural(review.questions.length, 'question')]);
    }

    return parts;
}

const summaryText = (review: Review) => {
    const text = summaryParts(review).map(([, part]) => part).join(' · ');
    return text === '' ? 'No issues found' : text;
};

/**
"3 errors · 4 warnings · … · 4 questions": each count scrolls the panel (never the editor) to its section.
*/
function renderSummary(review: Review, wrap: HTMLElement): HTMLElement {
    const line = element('p', 'summary');
    const parts = summaryParts(review);
    if (parts.length === 0) {
        line.textContent = 'No issues found';
        return line;
    }

    for (const [index, [key, text]] of parts.entries()) {
        if (index > 0) {
            line.append(' · ');
        }

        const jump = element('button', 'jump', text);
        jump.type = 'button';
        jump.addEventListener('click', () => {
            const target = [...wrap.querySelectorAll<HTMLElement>('[data-group]')].find(n => n.dataset.group === key);
            if (target instanceof HTMLDetailsElement) {
                target.open = true;
            }

            target?.scrollIntoView({block: 'start', behavior: 'smooth'});
        });
        line.append(jump);
    }

    return line;
}

const shortTime = (at: number) => new Date(at).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});

function renderQuestions(review: Review, jump?: Jump): HTMLElement[] {
    if (review.questions.length === 0) {
        return [];
    }

    const title = element('h2', 'questions-title', `Questions to ask (${review.questions.length})`);
    title.dataset.group = 'questions';
    const ul = element('ul', 'questions');
    for (const q of review.questions) {
        const li = element('li');
        const why = richText('p', 'why', q.why);
        const valid = (q.lines ?? []).filter(n => Number.isSafeInteger(n) && n >= 1);
        const lines = [...new Set(valid)].sort((a, b) => a - b);
        for (const line of lines) {
            const tag = jump ? 'button' : 'span';
            const ref = element(tag, 'ref', `L${line}`);
            if (jump && ref instanceof HTMLButtonElement) {
                ref.type = 'button';
                makeRevealing(ref, line, line, jump);
            }

            why.append(' ', ref);
        }

        li.append(richText('div', 'q', q.question), why);
        ul.append(li);
    }

    return [title, ul];
}

const SUMMARY_LABELS: Array<[keyof ReviewSummary, string]> = [
    ['overall', 'Overall:'], ['strengths', 'Strengths:'], ['weaknesses', 'Issues:'], ['complexity', 'Complexity:'],
];

/**
The labelled summary points; a review persisted before they existed shows its free-text rationale.
*/
function renderVerdict(review: Review): HTMLElement {
    if (!review.summary) {
        return richText('p', 'rationale', review.scoreRationale ?? '');
    }

    const ul = element('ul', 'verdict');
    for (const [key, label] of SUMMARY_LABELS) {
        const li = richText('li', undefined, review.summary[key]);
        li.prepend(element('strong', undefined, label), ' ');
        ul.append(li);
    }

    return ul;
}

function renderReview(state: PanelState & {review: Review}, collapsed: Set<string>, jump?: Jump): HTMLElement {
    const {review} = state;
    const isDimmed = state.stale || state.status === 'analyzing' || state.error !== null;
    const wrap = element('div', isDimmed ? 'review dimmed' : 'review');
    wrap.dataset.reviewedAt = String(review.reviewedAt);
    const band = bandOf(review.score);
    const scoreLine = element('div', 'score-line');
    scoreLine.append(element('span', 'score', `${review.score} / 6`), element('span', `band ${band}`, capitalize(band)));
    wrap.append(scoreLine, renderSummary(review, wrap), renderVerdict(review));
    if (review.usage) {
        const line = element('div', 'meta usage', usageText(review.usage, state.totalUsage));
        line.title = usageTitle(review.usage, state.totalUsage);
        wrap.append(line);
    }

    const meta = element('div', 'meta', `${review.servedBy.split('/').at(-1)} · ${shortTime(review.reviewedAt)}`);
    meta.title = `${review.servedBy} · reviewed version v${review.reviewedVersionId}`;
    wrap.append(meta);
    // A review persisted before highlights existed has no reviewedCode: nothing to map its lines onto.
    const lines = typeof review.reviewedCode === 'string' ? jump : undefined;
    const issues = renderIssues(review.issues, collapsed, lines);
    if (issues) {
        wrap.append(issues);
    }

    wrap.append(...renderQuestions(review, lines));
    return wrap;
}

function renderAlert(state: PanelState & {error: ReviewError}, options: RenderOptions): HTMLElement {
    const [headline, action] = ERROR_TEXT[state.error.kind] ?? ['Review failed'];
    const box = element('div', 'alert');
    box.append(element('p', 'alert-title', headline));
    // The provider's text adds detail, unless it only repeats the headline ("No API key set. …").
    if (!state.error.message.startsWith(headline)) {
        box.append(element('p', 'alert-detail', state.error.message));
    }

    if (action !== undefined) {
        const button = element('button', undefined, action === 'options' ? 'Open options' : 'Retry');
        button.type = 'button';
        button.addEventListener('click', () => {
            if (action === 'options') {
                options.onOpenOptions?.();
            } else {
                options.onAnalyze?.();
            }
        });
        box.append(button);
    }

    if (state.review) {
        box.append(element('p', 'alert-note', `Showing the previous review (from ${shortTime(state.review.reviewedAt)}).`));
    }

    return box;
}

function renderStale(state: PanelState, options: RenderOptions): HTMLElement {
    const banner = element('div', 'stale');
    if (state.autoUpdating) {
        // Auto-analyze reviews the change by itself: nothing to approve.
        banner.append(element('span', undefined, 'Code changed — updating automatically…'));
        return banner;
    }

    banner.append(element('span', undefined, 'Code changed since this review.'));
    if (state.status === 'analyzing') {
        banner.append(element('span', 'muted', 'Updating…'));
    } else if (state.status === 'ready') {
        const button = element('button', 'link', 'Re-analyze');
        button.type = 'button';
        button.addEventListener('click', () => {
            options.onAnalyze?.();
        });
        banner.append(button);
    }

    return banner;
}

type Reveal = (start: number, end: number) => void;
type Hover = (source: 'pointer' | 'focus', lines: {start: number; end: number} | null) => void;
type Jump = {onReveal: Reveal; onHover?: Hover};
export type RenderOptions = {
    onReveal?: Reveal;
    onHover?: Hover;
    onAnalyze?: () => void;
    onOpenOptions?: () => void;
};

const lineCount = (code: string) => code.split('\n').length;

export function render(root: HTMLElement, state: PanelState, options: RenderOptions = {}): void {
    // Groups the user collapsed stay collapsed while the same review is shown.
    const previous = root.querySelector<HTMLElement>(':scope > .review');
    const collapsed = new Set<string>();
    if (state.review && previous?.dataset.reviewedAt === String(state.review.reviewedAt)) {
        for (const g of previous.querySelectorAll<HTMLDetailsElement>('details.issue-group')) {
            if (!g.open) {
                collapsed.add(g.dataset.group ?? '');
            }
        }
    }

    const nodes: HTMLElement[] = [];
    const message = STATUS_TEXT[state.status];
    if (message !== undefined) {
        nodes.push(element('p', 'status', message[0]));
        if (message[1] !== undefined) {
            nodes.push(element('p', 'hint', message[1]));
        }
    }

    if (state.status === 'analyzing' && !state.review && state.snapshot) {
        const lines = plural(lineCount(state.snapshot.code), 'line');
        nodes.push(element('p', 'status first-run', `Reviewing ${lines}…`));
    }

    if (state.error) {
        nodes.push(renderAlert({...state, error: state.error}, options));
    }

    if (state.stale && state.review && state.snapshot) {
        nodes.push(renderStale(state, options));
    }

    if (state.review) {
        const jump = options.onReveal ? {onReveal: options.onReveal, onHover: options.onHover} : undefined;
        nodes.push(renderReview({...state, review: state.review}, collapsed, jump));
    }

    root.replaceChildren(...nodes);
}

/**
Text for the panel's polite live region: set when a review finishes or fails, empty otherwise,
so re-renders (e.g. on every snapshot) don't repeat it.
*/
export function announcement(state: PanelState): string {
    if (state.error) {
        return `Review failed: ${(ERROR_TEXT[state.error.kind] ?? ['Review failed'])[0]}`;
    }

    if (state.status === 'ready' && state.review && !state.stale) {
        const {review} = state;
        return `Review ready: ${review.score} / 6, ${capitalize(bandOf(review.score))}. ${summaryText(review)}`;
    }

    return '';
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

const analyzeLabel = (state: PanelState, now: number) => {
    if (state.status !== 'analyzing') {
        return 'Analyze';
    }

    return state.progress ? `Analyzing… ${Math.max(0, Math.floor((now - state.progress.startedAt) / 1000))}s` : 'Analyzing…';
};

/**
The 1 s tick while analyzing: updates only the current step's elapsed text in the stepper container
and the Analyze button's seconds, so the spinner and everything in the result survive (a full render
replaces every node).
*/
export function tickElapsed(root: HTMLElement, state: PanelState, now = Date.now(), analyze?: HTMLButtonElement): void {
    if (!state.progress || state.status !== 'analyzing') {
        return;
    }

    if (analyze) {
        const label = analyzeLabel(state, now);
        if (analyze.textContent !== label) {
            analyze.textContent = label;
        }
    }

    const span = root.querySelector(':scope > ol.progress > li.current > span.elapsed');
    const text = elapsedText(state.progress, now);
    if (span && span.textContent !== text) {
        span.textContent = text;
    }
}

export type Controls = {
    analyze: HTMLButtonElement;
    problem: HTMLTextAreaElement;
    problemBox: HTMLDetailsElement;
    problemLabel: HTMLElement;
};

const ANALYZE_DISABLED: Partial<Record<PanelState['status'], string>> = {
    analyzing: 'A review is running',
    'no-pad': 'Open a Rustpad pad in this tab first',
    'no-editor': 'The Rustpad editor wasn\'t found on this page',
    empty: 'The pad is empty: nothing to review yet',
};

export function syncControls(c: Controls, state: PanelState, now = Date.now()): void {
    const why = ANALYZE_DISABLED[state.status];
    c.analyze.disabled = why !== undefined;
    c.analyze.title = why ?? '';
    c.analyze.textContent = analyzeLabel(state, now);
    c.analyze.setAttribute('aria-busy', String(state.status === 'analyzing'));
    const isFocused = c.problem.ownerDocument.activeElement === c.problem;
    if (!isFocused && c.problem.value !== state.problem) {
        c.problem.value = state.problem;
    }

    const problem = state.problem.trim();
    c.problemLabel.textContent = problem === '' ? 'Problem statement (optional)' : `Problem: ${problem.replaceAll(/\s+/gu, ' ')}`;
    c.problemBox.hidden = state.status === 'no-pad' || state.status === 'no-editor';
    // Collapsed when a review arrives (once per review) and it holds text; the user can open it again.
    const reviewed = state.review ? String(state.review.reviewedAt) : '';
    if (isFocused || problem === '' || reviewed === '' || reviewed === c.problemBox.dataset.collapsedFor) {
        return;
    }

    c.problemBox.open = false;
    c.problemBox.dataset.collapsedFor = reviewed;
}
