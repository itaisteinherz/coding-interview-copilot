// All candidate code and model text goes into the DOM as text nodes (textContent), never as HTML.
import {diffStats, lineDiff} from '../shared/diff.js';
import {issueRange, kindOf} from '../shared/highlights.js';
import {bandOf, type Band, type ScoreScale} from '../shared/score.js';
import {sparklineGeometry} from '../shared/sparkline.js';
import {lineCount, plural} from '../shared/text.js';
import {
    SUMMARY_LABELS,
    type Issue,
    type Question,
    type ReviewSummary,
} from '../shared/types.js';
import {
    dateTime,
    duration,
    formatClockTime,
    formatScore,
    padName,
} from './format.js';
import {buildJourney, sessionSparklineScores, type JourneyStep} from './journey.js';
import type {HistoryReview, Session, SessionMeta} from './types.js';

type Child = Node | string;

const SVG_NS = 'http://www.w3.org/2000/svg';
const SPARK_W = 48;
const SPARK_H = 20;
const COPY_FEEDBACK_MS = 1500;
const cleanups = new WeakMap<HTMLElement, () => void>();

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, ...children: Child[]): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className !== undefined) {
        node.className = className;
    }

    node.append(...children);
    return node;
}

function svgElement<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>, ...children: SVGElement[]): SVGElementTagNameMap[K] {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) {
        node.setAttribute(name, value);
    }

    node.append(...children);
    return node;
}

function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
    const b = element('button', className, label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
}

type SessionHandlers = {
    onExport: () => void;
    onDelete: () => void;
    onCopy: (code: string) => Promise<void>;
};

type DrawerMode = 'code' | 'diff' | 'review';

export type ViewState = {
    open: Set<number>;
    modes: Map<number, DrawerMode>;
};

export function sortSessions(metas: SessionMeta[]): SessionMeta[] {
    return [...metas].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
}

/**
The session list, newest first; the selected session is marked with aria-current.
*/
export function renderList(container: HTMLElement, metas: SessionMeta[], selectedId: string | undefined, onSelect: (id: string) => void): void {
    const items = sortSessions(metas).map(m => {
        const pad = element('span', 'pad', padName(m.padUrl));
        const stats = [
            duration(m.lastActivityAt - m.startedAt),
            m.reviewCount === 0 ? 'unreviewed' : plural(m.reviewCount, 'review'),
        ];
        const hasScore = m.lastScore !== null && m.lastScale !== undefined;
        const score = element(
            'span',
            hasScore ? `score ${bandOf(m.lastScore!, m.lastScale!)}` : 'score',
            hasScore ? formatScore(m.lastScore!, m.lastScale) : '–',
        );
        const b = button('', 'session', () => {
            onSelect(m.id);
        });
        b.dataset.id = m.id;
        b.title = m.padUrl;
        b.append(
            element('span', 'row', pad, score),
            element('span', 'when', dateTime(m.startedAt)),
            element('span', 'stats', stats.join(' · ')),
        );
        if (m.id === selectedId) {
            b.setAttribute('aria-current', 'true');
        }

        return element('li', undefined, b);
    });
    container.replaceChildren(...items);
}

function makeSparkline(scores: number[], scale: ScoreScale, band: Band): SVGSVGElement {
    const geom = sparklineGeometry(scores, scale, {width: SPARK_W, height: SPARK_H});
    const children: SVGElement[] = [];
    if (geom.lastPoint !== null) {
        if (geom.baseline !== null) {
            children.push(svgElement('line', {class: 'spark-base', ...geom.baseline}));
        }

        if (geom.polyline !== null) {
            children.push(svgElement('polyline', {class: 'spark-line', points: geom.polyline}));
        }

        children.push(svgElement('circle', {
            class: `spark-last ${band}`,
            cx: geom.lastPoint.cx,
            cy: geom.lastPoint.cy,
            r: '2.8',
        }));
    }

    return svgElement('svg', {
        class: 'spark',
        width: String(geom.width),
        height: String(geom.height),
        viewBox: `0 0 ${geom.width} ${geom.height}`,
        'aria-hidden': 'true',
    }, ...children);
}

function makeTrashIcon(): SVGSVGElement {
    return svgElement(
        'svg',
        {
            width: '16',
            height: '16',
            viewBox: '0 0 16 16',
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': '1.5',
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            'aria-hidden': 'true',
        },
        svgElement('path', {d: 'M2.5 4h11'}),
        svgElement('path', {d: 'M6 4V2.5a.5.5 0 0 1 .5-.5h3a.5.5 0 0 1 .5.5V4'}),
        svgElement('path', {d: 'M4 4l.7 9.1a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9L12 4'}),
        svgElement('path', {d: 'M6.5 7v4'}),
        svgElement('path', {d: 'M9.5 7v4'}),
    );
}

function makeSmallIcon(kind: string, ...children: SVGElement[]): SVGSVGElement {
    return svgElement(
        'svg',
        {
            width: '14',
            height: '14',
            viewBox: '0 0 16 16',
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': '1.5',
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            'aria-hidden': 'true',
            'data-icon': kind,
        },
        ...children,
    );
}

function makeClipboardIcon(): SVGSVGElement {
    return makeSmallIcon(
        'clipboard',
        svgElement('rect', {
            x: '5.5', y: '1.75', width: '5', height: '2.5', rx: '0.75',
        }),
        svgElement('path', {d: 'M5.5 3h-1a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1h-1'}),
    );
}

function makeCheckIcon(): SVGSVGElement {
    return makeSmallIcon('check', svgElement('path', {d: 'M3.5 8.5l3 3 6-6.5'}));
}

function makeCopyErrorIcon(): SVGSVGElement {
    return makeSmallIcon(
        'error',
        svgElement('path', {d: 'M4.5 4.5l7 7'}),
        svgElement('path', {d: 'M11.5 4.5l-7 7'}),
    );
}

function safePadUrlNode(padUrl: string): HTMLElement {
    try {
        const parsed = new URL(padUrl);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            const link = element('a', 'muted url', padUrl);
            link.href = parsed.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            return link;
        }
    } catch {
        // Fall through to plain text for non-URL strings.
    }

    return element('p', 'muted url', padUrl);
}

function sessionHeader(session: Session, handlers: SessionHandlers): HTMLElement {
    const spark = sessionSparklineScores(session);
    const finalReview = session.reviews.at(-1);
    const titleChildren: Child[] = [element('h2', undefined, padName(session.padUrl))];

    if (spark !== null) {
        const finalScore = spark.scores.at(-1)!;
        const sparkline = makeSparkline(spark.scores, spark.scale, spark.band);
        const pill = element('span', `score ${spark.band}`, formatScore(finalScore, spark.scale));
        const scoreWrap = element('div', 'detail-score', sparkline, pill);
        const trajectory = spark.scores.length > 1 ? ` · Scores: ${spark.scores.join(' → ')}` : '';
        scoreWrap.title = `Final score ${formatScore(finalScore, spark.scale)}${trajectory}`;
        titleChildren.push(scoreWrap);
    } else if (finalReview !== undefined) {
        const pill = element('span', 'score', formatScore(finalReview.score, finalReview.scale));
        const scoreWrap = element('div', 'detail-score', pill);
        scoreWrap.title = `Final score ${formatScore(finalReview.score, finalReview.scale)}`;
        titleChildren.push(scoreWrap);
    }

    const exportButton = button('Export', 'primary', handlers.onExport);
    exportButton.title = 'Export session as Markdown';

    const trashButton = element('button', 'danger icon-btn', makeTrashIcon());
    trashButton.type = 'button';
    trashButton.setAttribute('aria-label', 'Delete session');
    trashButton.title = 'Delete session';
    trashButton.addEventListener('click', handlers.onDelete);

    const actions = element('div', 'actions', exportButton, trashButton);
    const topRow = element('div', 'detail-top', element('div', 'detail-title', ...titleChildren), actions);

    const facts = [
        `${dateTime(session.startedAt)} – ${formatClockTime(session.lastActivityAt).slice(0, 5)}`,
        duration(session.lastActivityAt - session.startedAt),
        session.language,
        session.reviews.length === 0 ? 'unreviewed' : plural(session.reviews.length, 'review'),
    ].filter(f => f !== '');
    const meta = element(
        'div',
        'detail-meta',
        safePadUrlNode(session.padUrl),
        element('p', 'muted', facts.join(' · ')),
    );

    return element('header', 'detail-head', topRow, meta);
}

function codeTable(code: string): HTMLElement {
    const rows = code.split('\n').map((text, index) => element(
        'div',
        'line',
        element('span', 'no', String(index + 1)),
        element('span', 'mark', ''),
        element('span', 'text', text === '' ? ' ' : text),
    ));
    return element('pre', 'code', ...rows);
}

function diffTable(lines: ReturnType<typeof lineDiff>): HTMLElement {
    const rows = lines.map(l => {
        const marker = l.op === 'add' ? '+' : (l.op === 'del' ? '−' : '');
        const lineNo = l.op === 'del' ? l.oldNo : l.newNo;
        return element(
            'div',
            `line ${l.op}`,
            element('span', 'no', lineNo === null ? '' : String(lineNo)),
            element('span', 'mark', marker),
            element('span', 'text', l.text === '' ? ' ' : l.text),
        );
    });
    return element('pre', 'code', ...rows);
}

function issueLines(issue: Pick<Issue, 'line' | 'endLine'>): string {
    const range = issueRange(issue);
    if (range === null) {
        return 'general';
    }

    return range[0] === range[1] ? `L${range[0]}` : `L${range[0]}–${range[1]}`;
}

function reviewSummaryNode(summary: ReviewSummary | string | undefined): HTMLElement {
    if (typeof summary === 'string') {
        return element('p', 'review-legacy', summary);
    }

    if (summary === undefined || summary === null) {
        return element('p', 'review-legacy', '');
    }

    const dl = element('dl', 'points');
    for (const [key, label] of SUMMARY_LABELS) {
        const text = typeof summary[key] === 'string' ? summary[key] : '';
        dl.append(element('dt', undefined, label), element('dd', undefined, text));
    }

    return dl;
}

function reviewIssueRow(issue: Issue): HTMLElement {
    const kind = kindOf(issue);
    return element(
        'li',
        `issue-item ${kind}`,
        element('span', 'issue-line', issueLines(issue)),
        element('span', 'issue-msg', issue.message),
    );
}

function reviewQuestionRow(question: Question): HTMLElement {
    const li = element('li', undefined, question.question);
    if (question.why.trim() !== '') {
        li.append(element('div', 'muted', question.why));
    }

    return li;
}

function reviewPane(review: HistoryReview): HTMLElement {
    const parts: HTMLElement[] = [
        reviewSummaryNode(review.summary),
        ...(review.issues.length > 0 ? [element('ul', 'issue-list', ...review.issues.map(issue => reviewIssueRow(issue)))] : []),
        ...(review.questions.length > 0
            ? [
                element('h4', 'review-subhead', 'Questions'),
                element('ol', 'question-list', ...review.questions.map(q => reviewQuestionRow(q))),
            ]
            : []),
    ];
    return element('div', 'review-pane', ...parts);
}

function resolveDrawerMode(step: JourneyStep, view: ViewState): DrawerMode {
    const saved = view.modes.get(step.key);
    if (saved === 'diff' && step.previousCode !== undefined) {
        return 'diff';
    }

    return saved === 'review' && step.review !== undefined ? 'review' : 'code';
}

function buildDrawerMeta(
    mode: DrawerMode,
    step: JourneyStep,
    language: string,
    diffLines: ReturnType<typeof lineDiff> | undefined,
): Child[] {
    if (mode === 'diff' && diffLines !== undefined) {
        const {added, removed} = diffStats(diffLines);
        const prefix = language === '' ? '' : `${language} · `;
        return added === 0 && removed === 0
            ? [`${prefix}no line changes`]
            : [prefix, element('span', 'add-n', `+${added}`), ' ', element('span', 'del-n', `−${removed}`)];
    }

    if (mode === 'review' && step.review !== undefined) {
        const count = step.review.issues.length;
        const issueText = count === 0 ? 'no issues' : plural(count, 'issue');
        return [`Review · ${formatScore(step.review.score, step.review.scale)} · ${issueText}`];
    }

    return [[language, plural(lineCount(step.code ?? ''), 'line')].filter(part => part !== '').join(' · ')];
}

function buildDrawer(step: JourneyStep, language: string, view: ViewState, drawerId: string): HTMLElement {
    const code = step.code ?? '';
    const canDiff = step.previousCode !== undefined;
    const canReview = step.review !== undefined;
    const metaNode = element('span', 'code-meta');
    const bar = element('div', 'code-bar', metaNode);
    const body = element('div');
    let cachedDiff: ReturnType<typeof lineDiff> | undefined;

    const getDiff = () => {
        cachedDiff ??= lineDiff(step.previousCode!, code);
        return cachedDiff;
    };

    const renderContent = () => {
        const mode = resolveDrawerMode(step, view);
        const diffLines = mode === 'diff' && canDiff ? getDiff() : undefined;
        metaNode.replaceChildren(...buildDrawerMeta(mode, step, language, diffLines));
        if (mode === 'diff' && diffLines !== undefined) {
            body.replaceChildren(diffTable(diffLines));
        } else if (mode === 'review' && step.review !== undefined) {
            body.replaceChildren(reviewPane(step.review));
        } else {
            body.replaceChildren(codeTable(code));
        }
    };

    const availableModes: Array<[DrawerMode, string]> = [
        ['code', 'Code'],
        ...(canDiff ? [['diff', 'Diff'] as [DrawerMode, string]] : []),
        ...(canReview ? [['review', 'Review'] as [DrawerMode, string]] : []),
    ];

    if (availableModes.length > 1) {
        const tabButtons = new Map<DrawerMode, HTMLButtonElement>();
        const syncTabs = () => {
            const active = resolveDrawerMode(step, view);
            for (const [mode, btn] of tabButtons) {
                btn.setAttribute('aria-pressed', String(mode === active));
            }
        };

        for (const [mode, label] of availableModes) {
            tabButtons.set(mode, button(label, 'mode-btn', () => {
                view.modes.set(step.key, mode);
                syncTabs();
                renderContent();
            }));
        }

        syncTabs();
        const tabs = element('div', 'mode-tabs', ...tabButtons.values());
        tabs.setAttribute('role', 'group');
        tabs.setAttribute('aria-label', 'Milestone details');
        bar.append(tabs);
    }

    renderContent();
    const drawer = element('div', 'code-drawer', bar, body);
    drawer.id = drawerId;
    return drawer;
}

type StepContext = {
    language: string;
    isLatestReview: boolean;
    handlers: SessionHandlers;
    view: ViewState;
    announce: (message: string) => void;
    isDisposed: () => boolean;
    timers: Set<ReturnType<typeof setTimeout>>;
};

function renderStep(step: JourneyStep, {
    language,
    isLatestReview,
    handlers,
    view,
    announce,
    isDisposed,
    timers,
}: StepContext): HTMLElement {
    const classes = ['step', step.kind];
    if (isLatestReview) {
        classes.push('latest-review');
        if (step.band !== null) {
            classes.push(step.band);
        }
    }

    const li = element('li', classes.join(' '));

    const shortTime = formatClockTime(step.at).slice(0, 5);
    const timeElement = element('span', 'step-time', shortTime);
    timeElement.title = formatClockTime(step.at);

    const scoreElement = element(
        'span',
        step.band === null ? 'step-score' : `step-score ${step.band}`,
        step.score === null ? '–' : formatScore(step.score, step.scale),
    );

    const deltaSymbol = step.delta?.symbol ?? '';
    const deltaElement = element('span', `step-delta ${step.delta?.dir ?? 'flat'}`, deltaSymbol);
    if (deltaSymbol !== '' && step.delta !== null) {
        deltaElement.title = step.delta.title;
    }

    const summaryElement = element('span', 'step-summary', step.summary);
    summaryElement.title = step.title;
    const integrityBadge = step.hasIntegrity ? element('span', 'badge integrity', 'Integrity') : undefined;
    if (integrityBadge !== undefined) {
        integrityBadge.title = 'Review flagged an integrity issue';
    }

    const textWrap = element(
        'span',
        'step-text',
        summaryElement,
        ...(step.kind === 'edit' ? [element('span', 'badge unreviewed', 'Unreviewed')] : []),
        ...(integrityBadge === undefined ? [] : [integrityBadge]),
    );

    const hasCode = step.code !== undefined;
    const drawerId = `drawer-${step.key}`;
    let drawer: HTMLElement | undefined;

    const mountDrawer = () => {
        if (!hasCode || drawer !== undefined) {
            return;
        }

        drawer = buildDrawer(step, language, view, drawerId);
        li.append(drawer);
        viewBtn.textContent = 'Hide';
        viewBtn.setAttribute('aria-expanded', 'true');
        viewBtn.setAttribute('aria-controls', drawerId);
        viewBtn.setAttribute('aria-label', `Hide details at ${shortTime}`);
    };

    const unmountDrawer = () => {
        if (drawer !== undefined) {
            drawer.remove();
            drawer = undefined;
        }

        viewBtn.textContent = 'View code';
        viewBtn.setAttribute('aria-expanded', 'false');
        viewBtn.removeAttribute('aria-controls');
        viewBtn.setAttribute('aria-label', `View code at ${shortTime}`);
    };

    const viewBtn = button('View code', 'step-btn', () => {
        if (!hasCode) {
            return;
        }

        if (view.open.has(step.key)) {
            view.open.delete(step.key);
            unmountDrawer();
        } else {
            view.open.add(step.key);
            mountDrawer();
        }
    });
    viewBtn.setAttribute('aria-expanded', 'false');
    viewBtn.setAttribute('aria-label', `View code at ${shortTime}`);
    viewBtn.disabled = !hasCode;
    if (!hasCode) {
        viewBtn.title = 'Code snapshot unavailable';
    }

    let copyTimer: ReturnType<typeof setTimeout> | undefined;
    let copySeq = 0;
    const clearCopyTimer = () => {
        if (copyTimer === undefined) {
            return;
        }

        clearTimeout(copyTimer);
        timers.delete(copyTimer);
        copyTimer = undefined;
    };

    const defaultCopyTitle = hasCode ? 'Copy full code snapshot' : 'Code snapshot unavailable';
    const copyBtn = element('button', 'step-btn copy-btn', makeClipboardIcon());
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => {
        if (step.code === undefined) {
            return;
        }

        const codeToCopy = step.code;
        const seq = ++copySeq;
        clearCopyTimer();
        void (async () => {
            try {
                await handlers.onCopy(codeToCopy);
                if (seq !== copySeq || isDisposed()) {
                    return;
                }

                copyBtn.replaceChildren(makeCheckIcon());
                copyBtn.classList.add('copied');
                copyBtn.classList.remove('copy-error');
                copyBtn.title = 'Copied';
                announce(`Copied code from ${shortTime}`);
            } catch {
                if (seq !== copySeq || isDisposed()) {
                    return;
                }

                copyBtn.replaceChildren(makeCopyErrorIcon());
                copyBtn.classList.remove('copied');
                copyBtn.classList.add('copy-error');
                copyBtn.title = 'Copy failed';
                announce(`Failed to copy code from ${shortTime}`);
            }

            clearCopyTimer();
            copyTimer = setTimeout(() => {
                if (copyTimer !== undefined) {
                    timers.delete(copyTimer);
                    copyTimer = undefined;
                }

                if (seq !== copySeq || isDisposed()) {
                    return;
                }

                copyBtn.replaceChildren(makeClipboardIcon());
                copyBtn.classList.remove('copied', 'copy-error');
                copyBtn.title = defaultCopyTitle;
            }, COPY_FEEDBACK_MS);
            timers.add(copyTimer);
        })();
    });
    copyBtn.setAttribute('aria-label', `Copy code at ${shortTime}`);
    copyBtn.title = defaultCopyTitle;
    copyBtn.disabled = !hasCode;

    const row = element(
        'div',
        'step-row',
        timeElement,
        scoreElement,
        deltaElement,
        textWrap,
        element('div', 'step-actions', viewBtn, copyBtn),
    );
    li.append(row);

    if (hasCode && view.open.has(step.key)) {
        mountDrawer();
    }

    return li;
}

/**
Clears any pending feedback timers attached to a previously rendered session container.
*/
export function clearSession(container: HTMLElement): void {
    cleanups.get(container)?.();
    cleanups.delete(container);
}

/**
The selected session: header with sparkline and actions, optional problem statement, and the progress rail.
`view` tracks expanded drawers and Code/Diff/Review mode selections so they survive live refreshes.
*/
export function renderSession(container: HTMLElement, session: Session, handlers: SessionHandlers, view: ViewState): void {
    clearSession(container);
    let isDisposedFlag = false;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    cleanups.set(container, () => {
        isDisposedFlag = true;
        for (const timer of timers) {
            clearTimeout(timer);
        }

        timers.clear();
    });
    const isDisposed = () => isDisposedFlag;

    const liveStatus = element('span', 'sr-only');
    liveStatus.setAttribute('role', 'status');
    liveStatus.setAttribute('aria-live', 'polite');
    const announce = (message: string) => {
        liveStatus.textContent = message;
    };

    const parts: HTMLElement[] = [sessionHeader(session, handlers), liveStatus];
    if (session.problem.trim() !== '') {
        const summary = element('summary', undefined, 'Problem statement');
        parts.push(element('details', 'problem', summary, element('p', 'pre', session.problem)));
    }

    const steps = buildJourney(session);
    if (steps.length === 0) {
        parts.push(element('p', 'empty', 'No code snapshots recorded yet.'));
    } else {
        let latestReviewIndex = -1;
        for (let i = steps.length - 1; i >= 0; i--) {
            if (steps[i].kind === 'review') {
                latestReviewIndex = i;
                break;
            }
        }

        const heading = element('h3', 'section-title', 'Progress ', element('span', 'n', String(steps.length)));
        const rail = element(
            'ol',
            'rail',
            ...steps.map((step, index) => renderStep(step, {
                language: session.language,
                isLatestReview: index === latestReviewIndex,
                handlers,
                view,
                announce,
                isDisposed,
                timers,
            })),
        );
        parts.push(element('section', 'progress', heading, rail));
    }

    container.replaceChildren(...parts);
}
