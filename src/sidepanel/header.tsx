import {useEffect, useState} from 'preact/hooks';
import {clock} from '../shared/clock.js';
import {
    DEFAULT_SCALE,
    bandOf,
    scaleOf,
    type ScoreScale,
} from '../shared/score.js';
import {PHASES, type PanelState, type Phase} from '../shared/types.js';
import {capitalize, seconds, shortTime} from './ui.js';
import {
    deltaText,
    errorHeadline,
    previousEntry,
    reviewNumber,
    scoresOnScale,
} from './view.js';

/**
"4 → 5 ▲1" once an earlier review on the same range exists in this tab, "4 /5" otherwise (out of the review's own
range), "– /5" (the configured range) before any.
*/
function Score({state, scale}: {state: PanelState; scale: ScoreScale}) {
    const {review} = state;
    if (!review) {
        return <span id='score' class='score none'>– <span class='of'>{`/${scale.max}`}</span></span>;
    }

    const previous = previousEntry(state);
    const delta = previous && deltaText(previous.score, review.score);
    return (
        <span id='score' class={`score ${bandOf(review.score, scaleOf(review))}`} data-score={String(review.score)}>
            {previous && delta
                ? (
                    <>
                        <span class='prev'>{String(previous.score)}</span>
                        <span class='arr'>→</span>
                        <b>{String(review.score)}</b>
                        <span class={`delta ${delta.dir}`}>{delta.text}</span>
                    </>
                )
                : (
                    <><b>{String(review.score)}</b> <span class='of'>{`/${scaleOf(review).max}`}</span></>
                )}
        </span>
    );
}

const SPARK_W = 44;
const SPARK_H = 22;

/**
This tab's review scores on the shown review's range, oldest to newest; a hollow point at the end while the next review runs.
*/
export function Sparkline({state}: {state: PanelState}) {
    const scores = scoresOnScale(state);
    const scale = state.review ? scaleOf(state.review) : DEFAULT_SCALE;
    const yOf = (score: number) => (SPARK_H - 3 - ((score - scale.min) / (scale.max - scale.min) * (SPARK_H - 6))).toFixed(1);

    const isPending = state.status === 'analyzing' && scores.length > 0;
    const slots = scores.length + (isPending ? 1 : 0);
    const xOf = (i: number) => (slots <= 1 ? SPARK_W - 5 : 3 + (i * (SPARK_W - 8) / (slots - 1))).toFixed(1);
    const last = scores.at(-1);
    return (
        <svg class='spark' width={SPARK_W} height={SPARK_H} viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} aria-hidden='true'>
            {last === undefined
                ? (
                    <line class='spark-base' x1={3} y1={SPARK_H / 2} x2={SPARK_W - 3} y2={SPARK_H / 2}/>
                )
                : (
                    <>
                        {slots === 1 && <line class='spark-base' x1={3} y1={yOf(last)} x2={xOf(0)} y2={yOf(last)}/>}
                        {scores.length > 1 && <polyline class='spark-line' points={scores.map((s, i) => `${xOf(i)},${yOf(s)}`).join(' ')}/>}
                        {isPending && (
                            <>
                                <line class='spark-pend-line' x1={xOf(scores.length - 1)} y1={yOf(last)} x2={xOf(scores.length)} y2={yOf(last)}/>
                                <circle class='spark-pending' cx={xOf(scores.length)} cy={yOf(last)} r={2.6}/>
                            </>
                        )}
                        <circle class={`spark-last ${bandOf(last, scale)}`} cx={xOf(scores.length - 1)} cy={yOf(last)} r={2.8}/>
                    </>
                )}
        </svg>
    );
}

type Status = {word: string; tone: 'ok' | 'warn' | 'err' | 'busy' | 'idle'; title: string};

const IDLE_WORDS: Partial<Record<PanelState['status'], [string, string]>> = {
    'no-pad': ['No pad', 'Open a pad in this tab (Rustpad or a site added in Options)'],
    'no-editor': ['No editor', 'No supported editor was found on this page'],
    empty: ['Empty pad', 'The pad has no code yet'],
};

/**
One word (or the elapsed seconds while a review runs) for the header.
*/
export function statusOf(state: PanelState, now: number): Status {
    const n = reviewNumber(state);
    if (state.status === 'analyzing') {
        const s = state.progress ? seconds(now - state.progress.startedAt) : 0;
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

function scoreTitle(state: PanelState): string {
    const {review} = state;
    const title = 'Open this session in History';
    if (!review) {
        return title;
    }

    const previous = previousEntry(state);
    const change = previous ? `, ${deltaText(previous.score, review.score).word.toLowerCase()} ${previous.score}` : '';
    const scale = scaleOf(review);
    const scores = scoresOnScale(state).join(', ');
    return `#${reviewNumber(state)} scored ${review.score}/${scale.max} ${capitalize(bandOf(review.score, scale))}${change}. Scores in this tab: ${scores}. ${title}`;
}

// Short labels so five steps fit side by side in a narrow panel; the full label is the step's tooltip.
const PHASE_LABEL: Record<Phase, {short: string; full: string}> = {
    sending: {short: 'Send', full: 'Sending code'},
    started: {short: 'Start', full: 'Model started'},
    thinking: {short: 'Think', full: 'Thinking'},
    writing: {short: 'Write', full: 'Writing review'},
    checking: {short: 'Check', full: 'Checking result'},
};

/**
The five-step progress bar under the header while analyzing. It holds no time; the elapsed seconds show once, as the header status.
*/
function Progress({progress}: {progress: NonNullable<PanelState['progress']>}) {
    const currentIndex = PHASES.indexOf(progress.phase);
    return (
        <ol class='progress' aria-label={`Review progress: ${PHASE_LABEL[progress.phase].full}`}>
            {PHASES.map((phase, index) => {
                const step = index < currentIndex ? (progress.reached.includes(phase) ? 'done' : 'skipped') : (index === currentIndex ? 'current' : '');
                return (
                    <li key={phase} class={step} title={PHASE_LABEL[phase].full} aria-current={step === 'current' ? 'step' : undefined}>
                        <span class='seg'/>
                        <span class='label'>{PHASE_LABEL[phase].short}</span>
                    </li>
                );
            })}
        </ol>
    );
}

const ANALYZE_DISABLED: Partial<Record<PanelState['status'], string>> = {
    analyzing: 'A review is running',
    'no-pad': 'Open a pad in this tab first',
    'no-editor': 'No supported editor was found on this page',
    empty: 'The pad is empty: nothing to review yet',
};

const GEAR = 'M8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8Z'
    + 'm5.3 3.3.1-.9-.1-.9 1.4-1.1-1.4-2.4-1.7.6a5 5 0 0 0-1.5-.9L9.8 1.6H7l-.3 1.7a5 5 0 0 0-1.5.9l-1.7-.6L2.1 6'
    + 'l1.4 1.1-.1.9.1.9-1.4 1.1 1.4 2.4 1.7-.6c.4.4.9.7 1.5.9l.3 1.7h2.8l.3-1.7c.6-.2 1.1-.5 1.5-.9l1.7.6 1.4-2.4Z';

type HeaderProps = {
    state: PanelState;
    /**
    The configured range, shown before the tab's first review; 1-5 until the settings load.
    */
    scale?: ScoreScale;
    onAnalyze(): void;
    onOpenHistory(): void;
    onOpenOptions(): void;
    now?: () => number;
};

/**
Score (opens History), sparkline, status, the time since the first review, History and Options icons, Analyze,
and the progress bar while a review runs.
*/
export function Header({
    state, scale = DEFAULT_SCALE, onAnalyze, onOpenHistory, onOpenOptions, now = Date.now,
}: HeaderProps) {
    const isBusy = state.status === 'analyzing';
    const {clockStartedAt} = state;
    const hasClock = clockStartedAt !== null;
    // Re-render every second while analyzing or the clock shows, so the status and the clock keep time.
    const [, setTick] = useState(0);
    useEffect(() => {
        if (!isBusy && !hasClock) {
            return;
        }

        const id = setInterval(() => {
            setTick(t => t + 1);
        }, 1000);
        return () => {
            clearInterval(id);
        };
    }, [isBusy, hasClock]);

    const at = now();
    const status = statusOf(state, at);
    const disabledWhy = ANALYZE_DISABLED[state.status];
    return (
        <>
            <div class='row'>
                <button id='scoreLink' type='button' class='scorelink' title={scoreTitle(state)} onClick={onOpenHistory}>
                    <Score state={state} scale={scale}/>
                    <span id='spark' class='spark-wrap'><Sparkline state={state}/></span>
                    <span class='sr-only'>Open this session in History</span>
                </button>
                {/* The clock sits under the status word, so a narrow header row keeps room for both */}
                <span class='state'>
                    <span id='status' class={isBusy ? 'status busy' : 'status'} title={status.title}>
                        <span class={`dot ${status.tone}`}/>
                        <span class='word'>{status.word}</span>
                    </span>
                    {clockStartedAt !== null && (
                        <time class='clock' title='Time since the first review' aria-label='Time since the first review'>
                            {clock(Math.max(0, at - clockStartedAt))}
                        </time>
                    )}
                </span>
                <span class='tools'>
                    <button
                        id='history'
                        type='button'
                        class='icon'
                        aria-label='History'
                        title='History: every session with its code snapshots and reviews'
                        onClick={onOpenHistory}
                    >
                        <svg aria-hidden='true' height='16' viewBox='0 0 16 16' width='16'>
                            <path
                                d='M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v2.2h2.2M8 5v3.2l2.2 1.4'
                                fill='none'
                                stroke='currentColor'
                                stroke-linecap='round'
                                stroke-width='1.5'
                            />
                        </svg>
                    </button>
                    <button
                        id='options'
                        type='button'
                        class='icon'
                        aria-label='Options'
                        title='Options: provider, API key, auto-analyze, highlighting'
                        onClick={onOpenOptions}
                    >
                        <svg aria-hidden='true' height='16' viewBox='0 0 16 16' width='16'>
                            <path
                                d={GEAR}
                                fill='none'
                                stroke='currentColor'
                                stroke-width='1.4'
                            />
                        </svg>
                    </button>
                </span>
                <button
                    id='analyze'
                    type='button'
                    disabled={disabledWhy !== undefined}
                    title={disabledWhy ?? 'Review the code in the pad now'}
                    aria-busy={isBusy ? 'true' : 'false'}
                    onClick={onAnalyze}
                >
                    {isBusy && <span class='spinner' aria-hidden='true'/>}
                    {isBusy ? 'Analyzing' : 'Analyze'}
                </button>
            </div>
            <div id='progress'>{isBusy && state.progress && <Progress progress={state.progress}/>}</div>
        </>
    );
}
