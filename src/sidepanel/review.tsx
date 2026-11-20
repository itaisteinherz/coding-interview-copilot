import type {ComponentChildren} from 'preact';
import {useState} from 'preact/hooks';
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
    jumpProps,
    lineCount,
    plural,
    rangeText,
    RichText,
    seconds,
    shortTime,
    type Jump,
} from './ui.js';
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
type WithReview = PanelState & {review: Review};

const lineEnd = (i: Issue) => Math.max(i.endLine ?? i.line!, i.line!);
const LineCell = ({issue}: {issue: Issue}) => <span class='line'>{issue.line === null ? '—' : rangeText(issue.line, lineEnd(issue))}</span>;

/**
A row of the shown review; it reveals and highlights its lines when `jump` is given and it has a line.
*/
function IssueRow({issue, kind, tag, jump}: {issue: Issue; kind: Kind; tag?: Tag; jump?: Jump}) {
    // The chip adds nothing under a heading that already names it ("integrity" under "Integrity").
    const hasChip = issue.category !== kind;
    return (
        <div class={`issue sev-${kind}`} {...(jump && issue.line !== null ? jumpProps(issue.line, lineEnd(issue), jump) : {})}>
            <LineCell issue={issue}/>
            <RichText as='span' class='msg' text={issue.message}>
                {(hasChip || tag !== undefined) && (
                    <>
                        {' '}
                        <span class='tags'>
                            {hasChip && <span class='chip'>{issue.category}</span>}
                            {tag !== undefined && <span class={`st ${tag}`}>{tag.toUpperCase()}</span>}
                        </span>
                    </>
                )}
            </RichText>
        </div>
    );
}

/**
A struck-through issue of the previous review: its lines refer to the previous code, so it is neither hoverable nor clickable.
*/
function FixedRow({issue}: {issue: Issue}) {
    return (
        <div class='issue sev-fixed'>
            <LineCell issue={issue}/>
            <span class='msg'>
                <RichText as='s' text={issue.message}/>
                {' '}
                <span class='tags'>
                    {issue.category !== 'integrity' && <span class='chip'>{issue.category}</span>}
                    <span class='st fixed'>FIXED</span>
                </span>
            </span>
        </div>
    );
}

type GroupProps = {
    group: string;
    label: string;
    n: number;
    collapsed: Set<string>;
    onToggle(group: string, isOpen: boolean): void;
    note?: string;
    children: ComponentChildren;
};

function IssueGroup({group, label, n, collapsed, onToggle, note, children}: GroupProps) {
    return (
        <details
            class={`issue-group ${group}`}
            data-group={group}
            open={!collapsed.has(group)}
            onToggle={event => {
                onToggle(group, event.currentTarget.open);
            }}
        >
            <summary>
                <h3>{label}</h3>
                <span class='n'>{String(n)}</span>
                {note !== undefined && <span class='none'>{note}</span>}
            </summary>
            {children}
        </details>
    );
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

/**
"3 errors · 4 warnings · … · 4 questions": each issue count scrolls the panel (never the editor) to its section and
opens it; the question count opens the Ask tab.
*/
function Counts({review, onShowAsk}: {review: Review; onShowAsk(): void}) {
    const parts = summaryParts(review);
    if (parts.length === 0) {
        return <p class='counts'>No issues found</p>;
    }

    function show(key: string, button: HTMLElement) {
        if (key === 'questions') {
            onShowAsk();
            return;
        }

        const target = button.closest('.rev')?.querySelector<HTMLDetailsElement>(`details[data-group=${CSS.escape(key)}]`);
        if (!target) {
            return;
        }

        target.open = true;
        target.scrollIntoView({block: 'start', behavior: 'smooth'});
    }

    return (
        <p class='counts'>
            {parts.map(([key, text], index) => (
                <>
                    {index > 0 && ' · '}
                    <button
                        type='button'
                        class='jump'
                        onClick={event => {
                            show(key, event.currentTarget);
                        }}
                    >
                        {text}
                    </button>
                </>
            ))}
        </p>
    );
}

const SUMMARY_LABELS: Array<[keyof ReviewSummary, string]> = [
    ['overall', 'Overall'], ['strengths', 'Strengths'], ['weaknesses', 'Issues'], ['complexity', 'Complexity'],
];

type CardProps = {
    state: WithReview;
    jump: Jump;
    collapsed: Set<string>;
    onToggle(group: string, isOpen: boolean): void;
    onShowAsk(): void;
};

/**
Verdict word, #n, time and duration, and the N NEW / N FIXED chips.
*/
function CardHead({state}: {state: WithReview}) {
    const {review, changes} = state;
    const band = bandOf(review.score);
    const duration = currentEntry(state)?.durationMs;
    const added = changes?.issues.filter(t => t === 'new').length ?? 0;
    const fixed = changes?.fixed.length ?? 0;
    return (
        <div class='rev-head'>
            <span class={`verdict ${band}`}>{capitalize(band)}</span>
            <span class='rev-meta' title={`${review.score} / 6 · reviewed version v${review.reviewedVersionId}`}>
                <b>{`#${reviewNumber(state)}`}</b>
                {` · ${shortTime(review.reviewedAt)}${duration === undefined ? '' : ` · took ${seconds(duration)}s`}`}
            </span>
            {(added > 0 || fixed > 0) && (
                <span class='chg'>
                    {added > 0 && <span class='st new'>{`${added} NEW`}</span>}
                    {fixed > 0 && <span class='st fixed'>{`${fixed} FIXED`}</span>}
                </span>
            )}
        </div>
    );
}

function ReviewCard({state, jump, collapsed, onToggle, onShowAsk}: CardProps) {
    const {review, changes} = state;
    const isDimmed = state.stale || state.status === 'analyzing' || state.error !== null;
    const n = reviewNumber(state);
    const fixed = changes?.fixed ?? [];
    // A review persisted before highlights existed has no reviewedCode: nothing to map its lines onto.
    const rowJump = typeof review.reviewedCode === 'string' ? jump : undefined;
    const hasWorse = review.issues.some(i => kindOf(i) === 'error' || kindOf(i) === 'warning');
    const groups = SECTION_ORDER
        .map(kind => ({kind, rows: review.issues.map((issue, index) => ({issue, tag: changes?.issues[index]})).filter(({issue}) => kindOf(issue) === kind)}))
        .filter(({rows}) => rows.length > 0);
    return (
        <article class={isDimmed ? 'rev dimmed' : 'rev'} aria-label={`Review ${n}${isDimmed ? ', outdated' : ', newest'}`}>
            {state.status === 'analyzing' && <p class='hold'>{`Still showing #${n} until #${n + 1} lands`}</p>}
            <CardHead state={state}/>
            {/* The four labelled summary points; a review persisted before they existed shows its free-text rationale. */}
            {review.summary
                ? (
                    <dl class='points'>
                        {SUMMARY_LABELS.map(([key, label]) => (
                            <>
                                <dt>{label}</dt>
                                <RichText as='dd' text={review.summary![key]}/>
                            </>
                        ))}
                    </dl>
                )
                : <RichText as='p' class='rationale' text={review.scoreRationale ?? ''}/>}
            <Counts review={review} onShowAsk={onShowAsk}/>
            {(groups.length > 0 || fixed.length > 0) && (
                <div class='issues'>
                    {groups.map(({kind, rows}) => (
                        <IssueGroup
                            key={kind}
                            group={kind}
                            label={KIND_LABEL[kind]}
                            n={rows.length}
                            collapsed={collapsed}
                            onToggle={onToggle}
                            note={kind === 'info' && !hasWorse ? 'no errors or warnings' : undefined}
                        >
                            {rows.map(({issue, tag}) => <IssueRow issue={issue} kind={kind} tag={tag} jump={rowJump}/>)}
                        </IssueGroup>
                    ))}
                    {fixed.length > 0 && (
                        <IssueGroup key='fixed' group='fixed' label={n > 1 ? `Fixed since #${n - 1}` : 'Fixed'} n={fixed.length} collapsed={collapsed} onToggle={onToggle}>
                            {fixed.map(issue => <FixedRow issue={issue}/>)}
                        </IssueGroup>
                    )}
                </div>
            )}
            {rowJump && review.issues.some(i => i.line !== null) && (
                <p class='hint'>Hover a row to highlight it in the pad; click to jump there.</p>
            )}
        </article>
    );
}

/**
One line per earlier review in this tab, newest first: time, score in its band colour, ▲/▼/= against the one
before it, and what changed. Then a link to the whole session in History.
*/
function Earlier({state, onOpenHistory}: {state: PanelState; onOpenHistory(): void}) {
    const entries = earlierEntries(state);
    if (entries.length === 0) {
        return null;
    }

    const rows = [];
    for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index];
        const before = index > 0 ? entries[index - 1] : undefined;
        const delta = before === undefined ? {text: '·', dir: 'flat' as const} : deltaText(before.score, entry.score);
        const word = {flat: 'Same as', up: 'Up from', down: 'Down from'}[delta.dir];
        rows.push(
            <li title={`#${entry.seq} · ${entry.score} / 6 · ${entry.change}`}>
                <span class='t'>{shortTime(entry.reviewedAt)}</span>
                <span class={`s ${entry.band}`}>{String(entry.score)}</span>
                <span class={`d ${delta.dir}`} title={before === undefined ? 'First review in this tab' : `${word} ${before.score}`}>{delta.text.slice(0, 1)}</span>
                <span class='c'>{entry.change}</span>
            </li>,
        );
    }

    return (
        <section class='earlier' aria-label='Earlier reviews'>
            <h2 class='section-title'>Earlier <span class='n'>{String(entries.length)}</span></h2>
            <ol class='rail'>{rows}</ol>
            <button type='button' class='link all' onClick={onOpenHistory}>See the whole session in History →</button>
        </section>
    );
}

type AlertProps = {
    state: PanelState & {error: ReviewError};
    onAnalyze(): void;
    onOpenOptions(): void;
};

function Alert({state, onAnalyze, onOpenOptions}: AlertProps) {
    const {error} = state;
    const [headline, action] = ERROR_TEXT[error.kind] ?? ['Review failed'];
    // The provider's text adds detail, unless it only repeats the headline ("No API key set. …").
    let detail: string | undefined = error.message;
    if (error.message.startsWith(headline)) {
        detail = error.kind === 'no-key' ? 'Reviews need an API key. It stays in this browser and is sent only to the provider.' : undefined;
    }

    return (
        <div class='alert' role='group' aria-label='Review failed'>
            <p class='alert-title'>{headline}</p>
            {detail !== undefined && <p class='alert-detail'>{detail}</p>}
            {action !== undefined && (
                <div class='alert-actions'>
                    <button type='button' class='btn primary' onClick={action === 'options' ? onOpenOptions : onAnalyze}>
                        {action === 'options' ? 'Open options' : 'Retry'}
                    </button>
                    {action === 'options' && <button type='button' class='btn' onClick={onAnalyze}>Retry</button>}
                </div>
            )}
            {state.review && (
                <p class='alert-note'>{`Showing the previous review (#${reviewNumber(state)}, from ${shortTime(state.review.reviewedAt)}) below, dimmed.`}</p>
            )}
        </div>
    );
}

/**
A re-review running over a shown review: says what is happening; the progress itself is in the header bar.
*/
function Pending({state}: {state: WithReview}) {
    const when = state.stale && state.snapshot ? `code changed ${shortTime(state.snapshot.capturedAt)}` : 'same code, on request';
    return (
        <div class='pend'>
            <div class='pend-head'>
                <span class='live-dot' aria-hidden='true'/>
                <b>{`#${reviewNumber(state) + 1} reviewing`}</b>
                <span class='when'>{`· ${when}`}</span>
            </div>
            <p class='pend-note'>
                {state.autoUpdating ? 'Updating automatically… progress is in the bar above.' : 'Analyze was clicked… progress is in the bar above.'}
            </p>
        </div>
    );
}

/**
The code changed since the shown review and no review is running. Auto-analyze reviews the change by itself: nothing to approve.
*/
function Stale({state, onAnalyze}: {state: WithReview; onAnalyze(): void}) {
    const n = reviewNumber(state);
    const when = state.snapshot ? `${shortTime(state.snapshot.capturedAt)} · ` : '';
    return (
        <div class='pend changed stale'>
            <div class='pend-head'>
                <span class='warn-dot' aria-hidden='true'/>
                <b>{`Code changed since #${n}`}</b>
                {!state.autoUpdating && state.status === 'ready' && <button type='button' class='pend-btn' onClick={onAnalyze}>Re-analyze</button>}
            </div>
            <p class='pend-note'>
                {state.autoUpdating ? `${when}Updating automatically…` : `${when}Auto-analyze is off. #${n} below may be out of date.`}
            </p>
        </div>
    );
}

/**
Before the first review: where the timeline will be, in outline.
*/
function Ghost() {
    return (
        <div class='ghostline'>
            <h2 class='section-title'>Your review timeline will appear here</h2>
            <ul class='ghost-rail' aria-hidden='true'>
                {['70%', '85%', '60%'].map(width => <li><span style={{width}}/></li>)}
            </ul>
            <p class='ghost-text'>
                Each review lands here with its score change, and issues tagged <span class='st new'>NEW</span>,{' '}
                <span class='st same'>SAME</span> or <span class='st fixed'>FIXED</span>. Older ones fold into one line each.
                Questions go to <b>Ask</b>; the problem statement and token use live in <b>Setup</b>.
            </p>
        </div>
    );
}

type ReviewTabProps = {
    state: PanelState;
    jump: Jump;
    onAnalyze(): void;
    onOpenOptions(): void;
    onOpenHistory(): void;
    onShowAsk(): void;
};

/**
The Review tab. Issue groups the user collapsed stay collapsed, for this review and the next ones.
*/
export function ReviewTab({state, jump, onAnalyze, onOpenOptions, onOpenHistory, onShowAsk}: ReviewTabProps) {
    const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
    function onToggle(group: string, isOpen: boolean) {
        setCollapsed(previous => {
            const next = new Set(previous);
            if (isOpen) {
                next.delete(group);
            } else {
                next.add(group);
            }

            return next;
        });
    }

    const message = STATUS_TEXT[state.status];
    const {review, error} = state;
    const withReview = review ? {...state, review} : undefined;
    return (
        <>
            {message && (
                <div class='empty-state'>
                    <p class='status-text'>{message[0]}</p>
                    {message[1] !== undefined && <p class='hint'>{message[1]}</p>}
                </div>
            )}
            {state.status === 'analyzing' && !review && state.snapshot && (
                <p class='first-run'>{`Reviewing ${plural(lineCount(state.snapshot.code), 'line')}… progress is in the bar above.`}</p>
            )}
            {error && <Alert state={{...state, error}} onAnalyze={onAnalyze} onOpenOptions={onOpenOptions}/>}
            {withReview && (
                <>
                    {state.status === 'analyzing' ? <Pending state={withReview}/> : state.stale && state.snapshot && <Stale state={withReview} onAnalyze={onAnalyze}/>}
                    <ReviewCard state={withReview} jump={jump} collapsed={collapsed} onToggle={onToggle} onShowAsk={onShowAsk}/>
                    <Earlier state={state} onOpenHistory={onOpenHistory}/>
                </>
            )}
            {!review && state.status === 'ready' && (
                <p class='empty-state status-text'>No review yet. Click Analyze, or let Auto-analyze start one as the candidate types.</p>
            )}
            {!review && (state.status === 'ready' || state.status === 'error') && <Ghost/>}
        </>
    );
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
        const counts = summaryParts(review).map(([, part]) => part).join(' · ');
        return `Review ready: ${review.score} / 6, ${capitalize(bandOf(review.score))}. ${counts === '' ? 'No issues found' : counts}`;
    }

    return '';
}
