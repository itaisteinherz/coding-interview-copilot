import {bandOf} from '../shared/score.js';
import type {
    Issue,
    PanelState,
    Review,
    ReviewSummary,
} from '../shared/types.js';
import type {ReviewError} from '../review/client.js';
import {
    capitalize,
    element,
    lineCount,
    makeRevealing,
    plural,
    rangeText,
    richText,
    seconds,
    shortTime,
    type Hover,
    type Jump,
    type Reveal,
} from './dom.js';
import {
    currentEntry,
    deltaText,
    earlierEntries,
    ERROR_TEXT,
    errorHeadline,
    kindOf,
    reviewNumber,
    type Kind,
} from './view.js';

const STATUS_TEXT: Partial<Record<PanelState['status'], [text: string, hint?: string]>> = {
    empty: ['The pad is empty. Analyze becomes available once the candidate writes code.'],
    'no-pad': ['Open a Rustpad pad in this tab to start.', 'Pad already open? Reload the tab. Self-hosted Rustpad? Add its origin in Options.'],
    'no-editor': ['Couldn\'t find the Rustpad editor on this page.', 'Reload the tab once the pad has loaded.'],
};

const KIND_LABEL: Record<Kind, string> = {
    integrity: 'Integrity', error: 'Error', warning: 'Warning', info: 'Info',
};
// Sections in the panel: integrity first. The count line counts severities first.
const SECTION_ORDER: Kind[] = ['integrity', 'error', 'warning', 'info'];
const SUMMARY_ORDER: Kind[] = ['error', 'warning', 'info', 'integrity'];
const KIND_COUNT: Record<Kind, (n: number) => string> = {
    error: n => plural(n, 'error'),
    warning: n => plural(n, 'warning'),
    info: n => `${n} info`,
    integrity: n => `${n} integrity`,
};

type Tag = 'new' | 'same' | 'fixed';
const tagNode = (tag: Tag) => element('span', `st ${tag}`, tag.toUpperCase());

function renderIssueRow(i: Issue, kind: Kind, tag: Tag | undefined, jump?: Jump): HTMLElement {
    const row = element('div', `issue sev-${kind}`);
    const end = i.line === null ? null : Math.max(i.endLine ?? i.line, i.line);
    row.append(element('span', 'line', i.line === null ? '—' : rangeText(i.line, end!)));
    const message = richText('span', 'msg', i.message);
    const tags = element('span', 'tags');
    // The chip adds nothing under a heading that already names it ("integrity" under "Integrity").
    if (i.category !== kind) {
        tags.append(element('span', 'chip', i.category));
    }

    if (tag !== undefined) {
        tags.append(tagNode(tag));
    }

    if (tags.childElementCount > 0) {
        message.append(' ', tags);
    }

    row.append(message);
    if (jump && i.line !== null) {
        row.setAttribute('role', 'button');
        row.tabIndex = 0;
        makeRevealing(row, i.line, end!, jump);
    }

    return row;
}

/**
A struck-through issue of the previous review: its lines refer to the previous code, so it is neither hoverable nor clickable.
*/
function renderFixedRow(i: Issue): HTMLElement {
    const row = element('div', 'issue sev-fixed');
    const end = i.line === null ? null : Math.max(i.endLine ?? i.line, i.line);
    row.append(element('span', 'line', i.line === null ? '—' : rangeText(i.line, end!)));
    const message = element('span', 'msg');
    message.append(richText('s', undefined, i.message));
    const tags = element('span', 'tags');
    if (i.category !== 'integrity') {
        tags.append(element('span', 'chip', i.category));
    }

    tags.append(tagNode('fixed'));
    message.append(' ', tags);
    row.append(message);
    return row;
}

function groupNode(key: string, label: string, n: number, collapsed: Set<string>): HTMLDetailsElement {
    const g = element('details', `issue-group ${key}`);
    g.dataset.group = key;
    g.open = !collapsed.has(key);
    const summary = element('summary');
    summary.append(element('h3', undefined, label), element('span', 'n', String(n)));
    g.append(summary);
    return g;
}

function renderIssues(state: PanelState & {review: Review}, collapsed: Set<string>, jump?: Jump): HTMLElement | null {
    const {review, changes} = state;
    const wrap = element('div', 'issues');
    const tagged = review.issues.map((issue, index) => ({issue, tag: changes?.issues[index]}));
    const hasWorse = review.issues.some(i => kindOf(i) === 'error' || kindOf(i) === 'warning');
    for (const kind of SECTION_ORDER) {
        const list = tagged.filter(({issue}) => kindOf(issue) === kind);
        if (list.length === 0) {
            continue;
        }

        const g = groupNode(kind, KIND_LABEL[kind], list.length, collapsed);
        if (kind === 'info' && !hasWorse) {
            g.querySelector('summary')!.append(element('span', 'none', 'no errors or warnings'));
        }

        g.append(...list.map(({issue, tag}) => renderIssueRow(issue, kind, tag, jump)));
        wrap.append(g);
    }

    if (changes && changes.fixed.length > 0) {
        const n = reviewNumber(state);
        const g = groupNode('fixed', n > 1 ? `Fixed since #${n - 1}` : 'Fixed', changes.fixed.length, collapsed);
        g.append(...changes.fixed.map(i => renderFixedRow(i)));
        wrap.append(g);
    }

    return wrap.childElementCount > 0 ? wrap : null;
}

/**
The count line's parts in order: [section key, text]. Zero counts are left out.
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
"3 errors · 4 warnings · … · 4 questions": each issue count scrolls the panel (never the editor) to its section;
the question count opens the Ask tab.
*/
function renderCounts(review: Review, wrap: HTMLElement, options: RenderOptions): HTMLElement {
    const line = element('p', 'counts');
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
            if (key === 'questions') {
                options.onShowAsk?.();
                return;
            }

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

const SUMMARY_LABELS: Array<[keyof ReviewSummary, string]> = [
    ['overall', 'Overall'], ['strengths', 'Strengths'], ['weaknesses', 'Issues'], ['complexity', 'Complexity'],
];

/**
The four labelled summary points; a review persisted before they existed shows its free-text rationale.
*/
function renderPoints(review: Review): HTMLElement {
    if (!review.summary) {
        return richText('p', 'rationale', review.scoreRationale ?? '');
    }

    const dl = element('dl', 'points');
    for (const [key, label] of SUMMARY_LABELS) {
        dl.append(element('dt', undefined, label), richText('dd', undefined, review.summary[key]));
    }

    return dl;
}

function renderReview(state: PanelState & {review: Review}, collapsed: Set<string>, options: RenderOptions): HTMLElement {
    const {review, changes} = state;
    const isDimmed = state.stale || state.status === 'analyzing' || state.error !== null;
    const card = element('article', isDimmed ? 'rev dimmed' : 'rev');
    const n = reviewNumber(state);
    card.dataset.reviewedAt = String(review.reviewedAt);
    card.setAttribute('aria-label', `Review ${n}${isDimmed ? ', outdated' : ', newest'}`);
    if (state.status === 'analyzing') {
        card.append(element('p', 'hold', `Still showing #${n} until #${n + 1} lands`));
    }

    const band = bandOf(review.score);
    const head = element('div', 'rev-head');
    const meta = element('span', 'rev-meta');
    const duration = currentEntry(state)?.durationMs;
    meta.append(element('b', undefined, `#${n}`), ` · ${shortTime(review.reviewedAt)}${duration === undefined ? '' : ` · took ${seconds(duration)}s`}`);
    meta.title = `${review.score} / 6 · reviewed version v${review.reviewedVersionId}`;
    head.append(element('span', `verdict ${band}`, capitalize(band)), meta);
    if (changes) {
        const added = changes.issues.filter(t => t === 'new').length;
        const chg = element('span', 'chg');
        if (added > 0) {
            chg.append(element('span', 'st new', `${added} NEW`));
        }

        if (changes.fixed.length > 0) {
            chg.append(element('span', 'st fixed', `${changes.fixed.length} FIXED`));
        }

        if (chg.childElementCount > 0) {
            head.append(chg);
        }
    }

    card.append(head, renderPoints(review), renderCounts(review, card, options));
    // A review persisted before highlights existed has no reviewedCode: nothing to map its lines onto.
    const jump = options.onReveal && typeof review.reviewedCode === 'string' ? {onReveal: options.onReveal, onHover: options.onHover} : undefined;
    const issues = renderIssues(state, collapsed, jump);
    if (issues) {
        card.append(issues);
        if (jump && review.issues.some(i => i.line !== null)) {
            card.append(element('p', 'hint', 'Hover a row to highlight it in the pad; click to jump there.'));
        }
    }

    return card;
}

/**
One line per earlier review in this tab, newest first: time, score in its band colour, ▲/▼/= against the one
before it, and what changed. Then a link to the whole session in History.
*/
function renderEarlier(state: PanelState, options: RenderOptions): HTMLElement | null {
    const entries = earlierEntries(state);
    if (entries.length === 0) {
        return null;
    }

    const section = element('section', 'earlier');
    section.setAttribute('aria-label', 'Earlier reviews');
    const title = element('h2', 'section-title', 'Earlier ');
    title.append(element('span', 'n', String(entries.length)));
    const ol = element('ol', 'rail');
    for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index];
        const before = index > 0 ? entries[index - 1] : undefined;
        const li = element('li');
        const delta = before === undefined ? {text: '·', dir: 'flat' as const} : deltaText(before.score, entry.score);
        const d = element('span', `d ${delta.dir}`, delta.text.slice(0, 1));
        d.title = before === undefined ? 'First review in this tab' : `${delta.dir === 'flat' ? 'Same as' : (delta.dir === 'up' ? 'Up from' : 'Down from')} ${before.score}`;
        li.append(
            element('span', 't', shortTime(entry.reviewedAt)),
            element('span', `s ${entry.band}`, String(entry.score)),
            d,
            element('span', 'c', entry.change),
        );
        li.title = `#${entry.seq} · ${entry.score} / 6 · ${entry.change}`;
        ol.append(li);
    }

    const all = element('button', 'link all', 'See the whole session in History →');
    all.type = 'button';
    all.addEventListener('click', () => {
        options.onOpenHistory?.();
    });
    section.append(title, ol, all);
    return section;
}

function renderAlert(state: PanelState & {error: ReviewError}, options: RenderOptions): HTMLElement {
    const [headline, action] = ERROR_TEXT[state.error.kind] ?? ['Review failed'];
    const box = element('div', 'alert');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Review failed');
    box.append(element('p', 'alert-title', headline));
    // The provider's text adds detail, unless it only repeats the headline ("No API key set. …").
    if (!state.error.message.startsWith(headline)) {
        box.append(element('p', 'alert-detail', state.error.message));
    } else if (state.error.kind === 'no-key') {
        box.append(element('p', 'alert-detail', 'Reviews need an API key. It stays in this browser and is sent only to the provider.'));
    }

    const actions = element('div', 'alert-actions');
    if (action !== undefined) {
        const button = element('button', 'btn primary', action === 'options' ? 'Open options' : 'Retry');
        button.type = 'button';
        button.addEventListener('click', () => {
            if (action === 'options') {
                options.onOpenOptions?.();
            } else {
                options.onAnalyze?.();
            }
        });
        actions.append(button);
        if (action === 'options') {
            const retry = element('button', 'btn', 'Retry');
            retry.type = 'button';
            retry.addEventListener('click', () => {
                options.onAnalyze?.();
            });
            actions.append(retry);
        }

        box.append(actions);
    }

    if (state.review) {
        box.append(element('p', 'alert-note', `Showing the previous review (#${reviewNumber(state)}, from ${shortTime(state.review.reviewedAt)}) below, dimmed.`));
    }

    return box;
}

/**
A re-review running over a shown review: says what is happening; the progress itself is in the header bar.
*/
function renderPending(state: PanelState & {review: Review}): HTMLElement {
    const n = reviewNumber(state);
    const card = element('div', 'pend');
    const head = element('div', 'pend-head');
    const dot = element('span', 'live-dot');
    dot.setAttribute('aria-hidden', 'true');
    const when = state.stale && state.snapshot ? `code changed ${shortTime(state.snapshot.capturedAt)}` : 'same code, on request';
    head.append(dot, element('b', undefined, `#${n + 1} reviewing`), element('span', 'when', `· ${when}`));
    const note = state.autoUpdating
        ? 'Updating automatically… progress is in the bar above.'
        : 'Analyze was clicked… progress is in the bar above.';
    card.append(head, element('p', 'pend-note', note));
    return card;
}

/**
The code changed since the shown review and no review is running.
*/
function renderStale(state: PanelState & {review: Review}, options: RenderOptions): HTMLElement {
    const n = reviewNumber(state);
    const banner = element('div', 'pend changed stale');
    const head = element('div', 'pend-head');
    const dot = element('span', 'warn-dot');
    dot.setAttribute('aria-hidden', 'true');
    head.append(dot, element('b', undefined, `Code changed since #${n}`));
    const when = state.snapshot ? `${shortTime(state.snapshot.capturedAt)} · ` : '';
    if (state.autoUpdating) {
        // Auto-analyze reviews the change by itself: nothing to approve.
        banner.append(head, element('p', 'pend-note', `${when}Updating automatically…`));
        return banner;
    }

    if (state.status === 'ready') {
        const button = element('button', 'pend-btn', 'Re-analyze');
        button.type = 'button';
        button.addEventListener('click', () => {
            options.onAnalyze?.();
        });
        head.append(button);
    }

    banner.append(head, element('p', 'pend-note', `${when}Auto-analyze is off. #${n} below may be out of date.`));
    return banner;
}

/**
Before the first review: where the timeline will be, in outline.
*/
function renderGhost(): HTMLElement {
    const box = element('div', 'ghostline');
    const rail = element('ul', 'ghost-rail');
    rail.setAttribute('aria-hidden', 'true');
    for (const width of ['70%', '85%', '60%']) {
        const bar = element('span');
        bar.style.width = width;
        const li = element('li');
        li.append(bar);
        rail.append(li);
    }

    const text = element('p', 'ghost-text');
    text.append(
        'Each review lands here with its score change, and issues tagged ',
        element('span', 'st new', 'NEW'),
        ', ',
        element('span', 'st same', 'SAME'),
        ' or ',
        element('span', 'st fixed', 'FIXED'),
        '. Older ones fold into one line each. Questions go to ',
        element('b', undefined, 'Ask'),
        '; the problem statement and token use live in ',
        element('b', undefined, 'Setup'),
        '.',
    );
    box.append(element('h2', 'section-title', 'Your review timeline will appear here'), rail, text);
    return box;
}

export type RenderOptions = {
    onReveal?: Reveal;
    onHover?: Hover;
    onAnalyze?: () => void;
    onOpenOptions?: () => void;
    onOpenHistory?: () => void;
    onShowAsk?: () => void;
};

/**
The Review tab.
*/
/**
Groups the user collapsed stay collapsed while the same review is shown.
*/
function collapsedGroups(root: HTMLElement, state: PanelState): Set<string> {
    const previous = root.querySelector<HTMLElement>(':scope > .rev');
    const collapsed = new Set<string>();
    if (state.review && previous?.dataset.reviewedAt === String(state.review.reviewedAt)) {
        for (const g of previous.querySelectorAll<HTMLDetailsElement>('details.issue-group')) {
            if (!g.open) {
                collapsed.add(g.dataset.group ?? '');
            }
        }
    }

    return collapsed;
}

function renderStatusMessage(status: PanelState['status']): HTMLElement | null {
    const message = STATUS_TEXT[status];
    if (message === undefined) {
        return null;
    }

    const box = element('div', 'empty-state');
    box.append(element('p', 'status-text', message[0]));
    if (message[1] !== undefined) {
        box.append(element('p', 'hint', message[1]));
    }

    return box;
}

export function render(root: HTMLElement, state: PanelState, options: RenderOptions = {}): void {
    const collapsed = collapsedGroups(root, state);
    const nodes: HTMLElement[] = [];
    const message = renderStatusMessage(state.status);
    if (message) {
        nodes.push(message);
    }

    if (state.status === 'analyzing' && !state.review && state.snapshot) {
        const lines = plural(lineCount(state.snapshot.code), 'line');
        nodes.push(element('p', 'first-run', `Reviewing ${lines}… progress is in the bar above.`));
    }

    if (state.error) {
        nodes.push(renderAlert({...state, error: state.error}, options));
    }

    if (state.review) {
        const withReview = {...state, review: state.review};
        if (state.status === 'analyzing') {
            nodes.push(renderPending(withReview));
        } else if (state.stale && state.snapshot) {
            nodes.push(renderStale(withReview, options));
        }

        nodes.push(renderReview(withReview, collapsed, options));
        const earlier = renderEarlier(state, options);
        if (earlier) {
            nodes.push(earlier);
        }
    } else if (state.status === 'ready' || state.status === 'error') {
        if (state.status === 'ready') {
            nodes.push(element('p', 'empty-state status-text', 'No review yet. Click Analyze, or let Auto-analyze start one as the candidate types.'));
        }

        nodes.push(renderGhost());
    }

    root.replaceChildren(...nodes);
}

/**
Text for the panel's polite live region: set when a review finishes or fails, empty otherwise,
so re-renders (e.g. on every snapshot) don't repeat it.
*/
export function announcement(state: PanelState): string {
    if (state.error) {
        return `Review failed: ${errorHeadline(state.error)}`;
    }

    if (state.status === 'ready' && state.review && !state.stale) {
        const {review} = state;
        return `Review ready: ${review.score} / 6, ${capitalize(bandOf(review.score))}. ${summaryText(review)}`;
    }

    return '';
}
