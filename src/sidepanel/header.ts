import {bandOf} from '../shared/score.js';
import {PHASES, type PanelState, type Phase} from '../shared/types.js';
import {
    capitalize,
    element,
    seconds,
    shortTime,
    svg,
} from './dom.js';
import {
    currentEntry,
    deltaText,
    earlierEntries,
    errorHeadline,
    reviewNumber,
} from './view.js';

export type HeaderParts = {
    score: HTMLElement;
    spark: HTMLElement;
    status: HTMLElement;
    scoreLink: HTMLElement;
};

/**
"4 → 5 ▲1" once an earlier review exists in this tab, "5 /6" for a first review, "– /6" before any.
*/
function renderScore(node: HTMLElement, state: PanelState): void {
    const {review} = state;
    if (!review) {
        node.className = 'score none';
        delete node.dataset.score;
        node.replaceChildren('– ', element('span', 'of', '/6'));
        return;
    }

    node.className = `score ${bandOf(review.score)}`;
    node.dataset.score = String(review.score);
    const previous = earlierEntries(state).at(-1);
    if (previous) {
        const delta = deltaText(previous.score, review.score);
        node.replaceChildren(
            element('span', 'prev', String(previous.score)),
            element('span', 'arr', '→'),
            element('b', undefined, String(review.score)),
            element('span', `delta ${delta.dir}`, delta.text),
        );
    } else {
        node.replaceChildren(element('b', undefined, String(review.score)), ' ', element('span', 'of', '/6'));
    }
}

const SPARK_W = 44;
const SPARK_H = 22;
const yOf = (score: number) => SPARK_H - 3 - ((score - 1) / 5 * (SPARK_H - 6));

/**
This tab's review scores, oldest to newest; a hollow point at the end while the next review runs.
*/
export function sparkline(state: PanelState): SVGElement {
    const scores = state.timeline.map(item => item.score);
    if (state.review && !currentEntry(state)) {
        scores.push(state.review.score); // A review persisted before the timeline existed
    }

    const isPending = state.status === 'analyzing' && scores.length > 0;
    const slots = scores.length + (isPending ? 1 : 0);
    const xOf = (i: number) => (slots <= 1 ? SPARK_W - 5 : 3 + (i * (SPARK_W - 8) / (slots - 1)));
    const root = svg('svg', {
        class: 'spark', width: SPARK_W, height: SPARK_H, viewBox: `0 0 ${SPARK_W} ${SPARK_H}`, 'aria-hidden': 'true',
    });
    if (scores.length === 0) {
        root.append(svg('line', {
            class: 'spark-base', x1: 3, y1: SPARK_H / 2, x2: SPARK_W - 3, y2: SPARK_H / 2,
        }));
        return root;
    }

    const points = scores.map((s, i) => `${xOf(i).toFixed(1)},${yOf(s).toFixed(1)}`);
    if (scores.length > 1) {
        root.append(svg('polyline', {class: 'spark-line', points: points.join(' ')}));
    }

    const last = scores.at(-1)!;
    const lastX = xOf(scores.length - 1);
    if (isPending) {
        const x = xOf(scores.length);
        root.append(
            svg('line', {
                class: 'spark-pend-line', x1: lastX.toFixed(1), y1: yOf(last).toFixed(1), x2: x.toFixed(1), y2: yOf(last).toFixed(1),
            }),
            svg('circle', {
                class: 'spark-pending', cx: x.toFixed(1), cy: yOf(last).toFixed(1), r: 2.6,
            }),
        );
    }

    root.append(svg('circle', {
        class: `spark-last ${bandOf(last)}`, cx: lastX.toFixed(1), cy: yOf(last).toFixed(1), r: 2.8,
    }));
    return root;
}

type Status = {word: string; tone: 'ok' | 'warn' | 'err' | 'busy' | 'idle'; title: string};

const IDLE_WORDS: Partial<Record<PanelState['status'], [string, string]>> = {
    'no-pad': ['No pad', 'Open a Rustpad pad in this tab'],
    'no-editor': ['No editor', 'The Rustpad editor wasn\'t found on this page'],
    empty: ['Empty pad', 'The pad has no code yet'],
};

const elapsed = (state: PanelState, now: number) => (state.progress ? seconds(now - state.progress.startedAt) : 0);

/**
One word (or the elapsed seconds while a review runs) for the header.
*/
export function statusOf(state: PanelState, now: number): Status {
    const n = reviewNumber(state);
    if (state.status === 'analyzing') {
        const s = elapsed(state, now);
        return {word: `${s}s`, tone: 'busy', title: `Review #${n + 1} running, ${s} s elapsed`};
    }

    if (state.error) {
        return state.error.kind === 'no-key'
            ? {word: 'No API key', tone: 'err', title: 'Add a key in Options'}
            : {word: 'Failed', tone: 'err', title: errorHeadline(state.error)};
    }

    const idle = IDLE_WORDS[state.status];
    if (idle) {
        return {word: idle[0], tone: 'idle', title: idle[1]};
    }

    if (!state.review) {
        return {word: 'Ready', tone: 'idle', title: 'No review yet'};
    }

    const at = shortTime(state.review.reviewedAt);
    return state.stale
        ? {word: 'Edited', tone: 'warn', title: `The code changed since #${n} (${at})`}
        : {word: 'Current', tone: 'ok', title: `#${n} at ${at} matches the pad`};
}

function renderStatus(node: HTMLElement, state: PanelState, now: number): void {
    const s = statusOf(state, now);
    node.className = s.tone === 'busy' ? 'status busy' : 'status';
    node.title = s.title;
    node.replaceChildren(element('span', `dot ${s.tone}`), element('span', 'word', s.word));
}

export function renderHeader(parts: HeaderParts, state: PanelState, now = Date.now()): void {
    renderScore(parts.score, state);
    parts.spark.replaceChildren(sparkline(state));
    renderStatus(parts.status, state, now);
    const scores = state.timeline.map(item => item.score).join(', ');
    const {review} = state;
    let title = 'Open this session in History';
    if (review) {
        const previous = earlierEntries(state).at(-1);
        const change = previous ? `, ${review.score === previous.score ? 'same as' : (review.score > previous.score ? 'up from' : 'down from')} ${previous.score}` : '';
        title = `#${reviewNumber(state)} scored ${review.score}/6 ${capitalize(bandOf(review.score))}${change}. Scores in this tab: ${scores}. ${title}`;
    }

    parts.scoreLink.title = title;
}

// Short labels so five steps fit side by side in a narrow panel; the full label is the step's tooltip.
const PHASE_LABEL: Record<Phase, {short: string; full: string}> = {
    sending: {short: 'Send', full: 'Sending code'},
    started: {short: 'Start', full: 'Model started'},
    thinking: {short: 'Think', full: 'Thinking'},
    writing: {short: 'Write', full: 'Writing review'},
    checking: {short: 'Check', full: 'Checking result'},
};

function renderProgress(progress: NonNullable<PanelState['progress']>): HTMLElement {
    const ol = element('ol', 'progress');
    ol.setAttribute('aria-label', `Review progress: ${PHASE_LABEL[progress.phase].full}`);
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
        li.append(element('span', 'seg'), element('span', 'label', PHASE_LABEL[phase].short));
        if (cls === 'current') {
            li.setAttribute('aria-current', 'step');
        }

        ol.append(li);
    }

    return ol;
}

/**
The five-step progress bar under the header: filled while analyzing, empty otherwise. It holds no time;
the elapsed seconds show once, as the header status.
*/
export function renderStepper(root: HTMLElement, state: PanelState): void {
    if (state.status === 'analyzing' && state.progress) {
        root.replaceChildren(renderProgress(state.progress));
    } else {
        root.replaceChildren();
    }
}

/**
The 1 s tick while analyzing: updates only the header status's seconds, so everything else survives.
*/
export function tickElapsed(status: HTMLElement, state: PanelState, now = Date.now()): void {
    if (!state.progress || state.status !== 'analyzing') {
        return;
    }

    const word = status.querySelector('.word');
    const s = statusOf(state, now);
    if (!word || word.textContent === s.word) {
        return;
    }

    word.textContent = s.word;
    status.title = s.title;
}

const ANALYZE_DISABLED: Partial<Record<PanelState['status'], string>> = {
    analyzing: 'A review is running',
    'no-pad': 'Open a Rustpad pad in this tab first',
    'no-editor': 'The Rustpad editor wasn\'t found on this page',
    empty: 'The pad is empty: nothing to review yet',
};

/**
Analyze, or "Analyzing" with a spinner while a review runs; disabled (with the reason as its tooltip) when it can't run.
*/
export function syncAnalyze(button: HTMLButtonElement, state: PanelState): void {
    const why = ANALYZE_DISABLED[state.status];
    button.disabled = why !== undefined;
    button.title = why ?? 'Review the code in the pad now';
    const isBusy = state.status === 'analyzing';
    button.setAttribute('aria-busy', String(isBusy));
    const mode = isBusy ? 'busy' : 'idle';
    if (button.dataset.mode === mode) {
        return;
    }

    button.dataset.mode = mode;
    if (isBusy) {
        const spinner = element('span', 'spinner');
        spinner.setAttribute('aria-hidden', 'true');
        button.replaceChildren(spinner, 'Analyzing');
    } else {
        button.replaceChildren('Analyze');
    }
}
