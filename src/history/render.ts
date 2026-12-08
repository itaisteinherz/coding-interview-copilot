// All candidate code and model text goes into the DOM as text nodes (textContent), never as HTML.
import {lineDiff} from '../shared/diff.js';
import {bandOf, type Band, type ScoreScale} from '../shared/score.js';
import {lineCount, plural} from '../shared/text.js';
import {
    clock,
    dateTime,
    duration,
    formatScore,
    padName,
} from './format.js';
import {buildJourney, sessionSparklineScores, type JourneyStep} from './journey.js';
import type {Session, SessionMeta} from './types.js';

type Child = Node | string;

const SVG_NS = 'http://www.w3.org/2000/svg';
const SPARK_W = 48;
const SPARK_H = 20;
const COPY_FEEDBACK_MS = 1500;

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

export type SessionHandlers = {
    onExport: () => void;
    onDelete: () => void;
    onCopy: (code: string) => Promise<void>;
};

export type ViewState = {
    open: Set<number>;
    diffModes: Set<number>;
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
    const span = scale.max === scale.min ? 1 : scale.max - scale.min;
    const yOf = (score: number) => (SPARK_H - 3 - (((score - scale.min) / span) * (SPARK_H - 6))).toFixed(1);
    const xOf = (i: number) => (scores.length <= 1 ? SPARK_W - 5 : 3 + (i * (SPARK_W - 8) / (scores.length - 1))).toFixed(1);
    const children: SVGElement[] = [];
    const last = scores.at(-1);
    if (last !== undefined) {
        if (scores.length === 1) {
            children.push(svgElement('line', {
                class: 'spark-base', x1: '3', y1: yOf(last), x2: xOf(0), y2: yOf(last),
            }));
        } else {
            children.push(svgElement('polyline', {
                class: 'spark-line',
                points: scores.map((s, i) => `${xOf(i)},${yOf(s)}`).join(' '),
            }));
        }

        children.push(svgElement('circle', {
            class: `spark-last ${band}`,
            cx: xOf(scores.length - 1),
            cy: yOf(last),
            r: '2.8',
        }));
    }

    return svgElement('svg', {
        class: 'spark',
        width: String(SPARK_W),
        height: String(SPARK_H),
        viewBox: `0 0 ${SPARK_W} ${SPARK_H}`,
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

function sessionHeader(session: Session, handlers: SessionHandlers): HTMLElement {
    const spark = sessionSparklineScores(session);
    const finalReview = session.reviews.at(-1);
    const titleChildren: Child[] = [element('h2', undefined, padName(session.padUrl))];

    if (spark !== null) {
        const finalScore = spark.scores.at(-1)!;
        const sparkline = makeSparkline(spark.scores, spark.scale, spark.band);
        const pill = element('span', `score ${spark.band}`, formatScore(finalScore, spark.scale));
        titleChildren.push(element('div', 'detail-score', sparkline, pill));
    } else if (finalReview !== undefined) {
        const pill = element('span', 'score', formatScore(finalReview.score, finalReview.scale));
        titleChildren.push(element('div', 'detail-score', pill));
    }

    const trashButton = element('button', 'danger icon-btn', makeTrashIcon());
    trashButton.type = 'button';
    trashButton.setAttribute('aria-label', 'Delete session');
    trashButton.title = 'Delete session';
    trashButton.addEventListener('click', handlers.onDelete);

    const actions = element('div', 'actions', button('Export', 'primary', handlers.onExport), trashButton);
    const topRow = element('div', 'detail-top', element('div', 'detail-title', ...titleChildren), actions);

    const facts = [
        `${dateTime(session.startedAt)} – ${clock(session.lastActivityAt).slice(0, 5)}`,
        duration(session.lastActivityAt - session.startedAt),
        session.language,
        session.reviews.length === 0 ? 'not reviewed' : plural(session.reviews.length, 'review'),
    ].filter(f => f !== '');
    const meta = element(
        'div',
        'detail-meta',
        element('p', 'muted url', session.padUrl),
        element('p', 'muted', facts.join(' · ')),
    );

    return element('header', 'detail-head', topRow, meta);
}

function codeTable(code: string): HTMLElement {
    const rows = code.split('\n').map((text, index) => element(
        'div',
        'line',
        element('span', 'no', String(index + 1)),
        element('span', 'text', text === '' ? ' ' : text),
    ));
    return element('pre', 'code', ...rows);
}

function diffTable(previousCode: string, code: string): HTMLElement {
    const rows = lineDiff(previousCode, code).map(l => {
        const marker = l.op === 'add' ? '+' : (l.op === 'del' ? '−' : '');
        return element(
            'div',
            `line ${l.op}`,
            element('span', 'no', l.newNo === null ? '' : String(l.newNo)),
            element('span', 'mark', marker),
            element('span', 'text', l.text === '' ? ' ' : l.text),
        );
    });
    return element('pre', 'code', ...rows);
}

function buildDrawer(step: JourneyStep, language: string, view: ViewState): HTMLElement {
    const code = step.code ?? '';
    const canDiff = step.previousCode !== undefined;
    const metaText = [language, plural(lineCount(code), 'line')].filter(part => part !== '').join(' · ');
    const bar = element('div', 'code-bar', element('span', 'code-meta', metaText));
    const body = element('div', 'code-body');

    const renderBody = () => {
        const isDiff = canDiff && view.diffModes.has(step.key);
        body.replaceChildren(isDiff ? diffTable(step.previousCode!, code) : codeTable(code));
    };

    if (canDiff) {
        const codeBtn = button('Code', 'mode-btn', () => {
            view.diffModes.delete(step.key);
            syncTabs();
            renderBody();
        });
        const diffBtn = button('Diff', 'mode-btn', () => {
            view.diffModes.add(step.key);
            syncTabs();
            renderBody();
        });
        const syncTabs = () => {
            const isDiff = view.diffModes.has(step.key);
            codeBtn.setAttribute('aria-pressed', String(!isDiff));
            diffBtn.setAttribute('aria-pressed', String(isDiff));
        };

        syncTabs();
        const tabs = element('div', 'mode-tabs', codeBtn, diffBtn);
        tabs.setAttribute('role', 'group');
        tabs.setAttribute('aria-label', 'Code view');
        bar.append(tabs);
    }

    renderBody();
    return element('div', 'code-drawer', bar, body);
}

type StepContext = {
    language: string;
    isLatestReview: boolean;
    handlers: SessionHandlers;
    view: ViewState;
};

function renderStep(step: JourneyStep, {
    language,
    isLatestReview,
    handlers,
    view,
}: StepContext): HTMLElement {
    const classes = ['step', step.kind];
    if (isLatestReview) {
        classes.push('latest-review');
        if (step.band !== null) {
            classes.push(step.band);
        }
    }

    const li = element('li', classes.join(' '));
    li.dataset.key = String(step.key);

    const timeElement = element('span', 'step-time', clock(step.at).slice(0, 5));
    timeElement.title = clock(step.at);

    const scoreElement = element(
        'span',
        step.band === null ? 'step-score' : `step-score ${step.band}`,
        step.score === null ? '–' : formatScore(step.score, step.scale),
    );

    const deltaElement = element('span', `step-delta ${step.delta?.dir ?? 'flat'}`, step.delta?.symbol ?? '·');
    deltaElement.title = step.delta?.title ?? 'Unreviewed edit';

    const summaryElement = element('span', 'step-summary', step.summary);
    summaryElement.title = step.title;

    const hasCode = step.code !== undefined;
    let drawer: HTMLElement | undefined;

    const mountDrawer = () => {
        if (!hasCode || drawer !== undefined) {
            return;
        }

        drawer = buildDrawer(step, language, view);
        li.append(drawer);
        viewBtn.textContent = 'Hide code';
        viewBtn.setAttribute('aria-expanded', 'true');
    };

    const unmountDrawer = () => {
        if (drawer !== undefined) {
            drawer.remove();
            drawer = undefined;
        }

        viewBtn.textContent = 'View code';
        viewBtn.setAttribute('aria-expanded', 'false');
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
    viewBtn.disabled = !hasCode;
    if (!hasCode) {
        viewBtn.title = 'Code snapshot unavailable';
    }

    let copyTimer: ReturnType<typeof setTimeout> | undefined;
    let copySeq = 0;
    const copyBtn = button('Copy', 'step-btn', () => {
        if (step.code === undefined) {
            return;
        }

        const codeToCopy = step.code;
        const seq = ++copySeq;
        clearTimeout(copyTimer);
        void (async () => {
            try {
                await handlers.onCopy(codeToCopy);
                if (seq !== copySeq) {
                    return;
                }

                copyBtn.textContent = 'Copied';
                copyBtn.classList.add('copied');
            } catch {
                if (seq !== copySeq) {
                    return;
                }

                copyBtn.textContent = 'Copy failed';
                copyBtn.classList.remove('copied');
            }

            clearTimeout(copyTimer);
            copyTimer = setTimeout(() => {
                if (seq !== copySeq) {
                    return;
                }

                copyBtn.textContent = 'Copy';
                copyBtn.classList.remove('copied');
            }, COPY_FEEDBACK_MS);
        })();
    });
    copyBtn.disabled = !hasCode;
    if (!hasCode) {
        copyBtn.title = 'Code snapshot unavailable';
    }

    const row = element(
        'div',
        'step-row',
        timeElement,
        scoreElement,
        deltaElement,
        summaryElement,
        element('div', 'step-actions', viewBtn, copyBtn),
    );
    li.append(row);

    if (hasCode && view.open.has(step.key)) {
        mountDrawer();
    }

    return li;
}

/**
The selected session: header with sparkline and actions, optional problem statement, and the progress rail.
`view` tracks expanded code drawers and Code/Diff mode selections so they survive live refreshes.
*/
export function renderSession(container: HTMLElement, session: Session, handlers: SessionHandlers, view: ViewState): void {
    const parts: HTMLElement[] = [sessionHeader(session, handlers)];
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
            })),
        );
        parts.push(element('section', 'progress', heading, rail));
    }

    container.replaceChildren(...parts);
}
