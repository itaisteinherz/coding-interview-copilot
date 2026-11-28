import type {ComponentChildren} from 'preact';
import {useLayoutEffect, useRef} from 'preact/hooks';
import type {Pack} from '../shared/pack.js';
import type {ScoreScale} from '../shared/score.js';
import type {PanelState} from '../shared/types.js';
import {lineCount, seconds, shortTime} from './ui.js';
import {currentEntry, reviewNumber} from './view.js';

export type PanelSettings = {autoAnalyze: boolean; highlightInEditor: boolean; scoreScale: ScoreScale};

const exact = (n: number) => n.toLocaleString('en-US');
const compactFormat = new Intl.NumberFormat('en-US', {notation: 'compact', maximumFractionDigits: 1});
const compact = (n: number) => compactFormat.format(n).replace('K', 'k');

/**
Tokens in plain words: "917 tokens (640 of them cached)", "1,104 tokens, 397 of them thinking".
*/
function tokensText(n: number, part: number, what: 'cached' | 'thinking'): string {
    if (part === 0) {
        return `${exact(n)} tokens`;
    }

    const ofThem = `${exact(part)} of them ${what}`;
    return what === 'cached' ? `${exact(n)} tokens (${ofThem})` : `${exact(n)} tokens, ${ofThem}`;
}

type Row = [key: string, value: string, title?: string];

function Kv({rows}: {rows: Row[]}) {
    return (
        <dl class='kv'>
            {rows.map(([key, value, title]) => (
                <>
                    <dt>{key}</dt>
                    <dd title={title}>{value}</dd>
                </>
            ))}
        </dl>
    );
}

function Section({title, from, children}: {title: string; from?: string; children: ComponentChildren}) {
    return (
        <section class='setup-section'>
            <h2 class='section-title'>{title}{from !== undefined && <> <span class='from'>{from}</span></>}</h2>
            {children}
        </section>
    );
}

function Pill({isOn, onText = 'On'}: {isOn: boolean | undefined; onText?: string}) {
    return isOn === undefined ? <span class='pill'>…</span> : <span class={isOn ? 'pill on' : 'pill'}>{isOn ? onText : 'Off'}</span>;
}

function lastReviewRows(review: NonNullable<PanelState['review']>, durationMs: number | undefined): Row[] {
    const reviewed = [shortTime(review.reviewedAt), durationMs === undefined ? '' : `took ${seconds(durationMs)} s`, `${lineCount(review.reviewedCode ?? '')} lines`]
        .filter(Boolean).join(' · ');
    const {usage} = review;
    return [
        ['Model', review.servedBy.split('/').at(-1) ?? review.servedBy, review.servedBy],
        ['Reviewed', reviewed, `Reviewed version v${review.reviewedVersionId}`],
        ...(usage
            ? [['Sent', tokensText(usage.input, usage.cached, 'cached')], ['Received', tokensText(usage.output, usage.reasoning, 'thinking')]] as Row[]
            : [['Tokens', 'Not reported by the provider']] as Row[]),
    ];
}

function sessionRows(state: PanelState, count: number): Row[] {
    const first = state.timeline[0]?.reviewedAt ?? state.review?.reviewedAt;
    const rows: Row[] = [['Reviews', `${count}${first === undefined ? '' : `, since ${shortTime(first)}`}`]];
    const total = state.totalUsage;
    if (total) {
        const full = `${exact(total.input)} sent (${exact(total.cached)} cached) · ${exact(total.output)} received (${exact(total.reasoning)} thinking)`;
        rows.push(['Tokens', `${compact(total.input)} sent · ${compact(total.output)} received`, full]);
    }

    return rows;
}

type SetupTabProps = {
    state: PanelState;
    settings: PanelSettings | null;
    /**
    The imported question packs, for the pack select.
    */
    packs: Pack[];
    onProblem(text: string): void;
    onPack(packId: string | null): void;
    onOpenHistory(): void;
    onOpenOptions(): void;
};

type PackGroup = {source?: string; packs: Pack[]};

/**
The select's entries in import order: the problems of a file with several, grouped under the file's name where its
first problem was; any other problem on its own.
*/
export function packGroups(packs: Pack[]): PackGroup[] {
    const counts = new Map<string, number>();
    for (const {source} of packs) {
        if (source !== undefined) {
            counts.set(source, (counts.get(source) ?? 0) + 1);
        }
    }

    const groups: PackGroup[] = [];
    const bySource = new Map<string, PackGroup>();
    for (const pack of packs) {
        const {source} = pack;
        if (source === undefined || counts.get(source)! < 2) {
            groups.push({packs: [pack]});
            continue;
        }

        let group = bySource.get(source);
        if (!group) {
            group = {source, packs: []};
            bySource.set(source, group);
            groups.push(group);
        }

        group.packs.push(pack);
    }

    return groups;
}

/**
The Setup tab: the question pack and the problem statement, the last review's model, timing and tokens, this tab's totals, and the two
settings that shape the panel (read-only; they are changed in Options). Model and tokens appear only here.
*/
export function SetupTab({
    state, settings, packs, onProblem, onPack, onOpenHistory, onOpenOptions,
}: SetupTabProps) {
    const problem = useRef<HTMLTextAreaElement>(null);
    const lastPadUrl = useRef(state.padUrl);
    const lastWorkerProblem = useRef<string | null>(null);
    // Sync the textarea when the pad changes or the worker sends a different problem while not actively editing.
    // Leaving unsent local edits intact when `state.problem === lastWorkerProblem.current` prevents a snapshot
    // push while the user clicked another window from wiping text before the 500 ms debounce fires.
    useLayoutEffect(() => {
        const field = problem.current!;
        const hasPadChanged = lastPadUrl.current !== state.padUrl;
        lastPadUrl.current = state.padUrl;
        const isEditing = field.ownerDocument.activeElement === field && field.ownerDocument.hasFocus();
        if (field.value === state.problem) {
            lastWorkerProblem.current = state.problem;
            return;
        }

        if (!hasPadChanged && (isEditing || state.problem === lastWorkerProblem.current)) {
            return;
        }

        field.value = state.problem;
        lastWorkerProblem.current = state.problem;
    });

    const {review, pack} = state;
    const count = state.timeline.at(-1)?.seq ?? (review ? 1 : 0);
    return (
        <>
            <div id='problemField' hidden={state.status === 'no-pad' || state.status === 'no-editor'}>
                <label class='field-label' for='pack'>
                    Question pack <span class='opt'>{packs.length === 0 ? 'import packs in Options' : 'fills in the problem'}</span>
                </label>
                <select
                    id='pack'
                    value={pack?.id ?? ''}
                    onChange={event => {
                        onPack(event.currentTarget.value === '' ? null : event.currentTarget.value);
                    }}
                >
                    <option value=''>None</option>
                    {packGroups(packs).map(group => (group.source === undefined
                        ? <option key={group.packs[0].id} value={group.packs[0].id}>{group.packs[0].title}</option>
                        : (
                            <optgroup key={group.source} label={group.source}>
                                {group.packs.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
                            </optgroup>
                        )))}
                </select>
                <label class='field-label' for='problem'>
                    Problem statement <span class='opt'>optional, sent with each review</span>
                </label>
                <textarea
                    ref={problem}
                    id='problem'
                    placeholder='Paste the interview problem'
                    rows={4}
                    onInput={event => {
                        onProblem(event.currentTarget.value);
                    }}
                />
            </div>
            <div id='setup'>
                <Section title='Last review' from={review ? `#${reviewNumber(state)}` : undefined}>
                    {review ? <Kv rows={lastReviewRows(review, currentEntry(state)?.durationMs)}/> : <p class='hint'>No review yet.</p>}
                </Section>
                <Section title='This session'>
                    {count > 0 ? <Kv rows={sessionRows(state, count)}/> : <p class='hint'>No reviews in this tab yet.</p>}
                </Section>
                <Section title='Settings'>
                    <ul class='settings'>
                        <li><span>Auto-analyze</span><Pill isOn={settings?.autoAnalyze} onText='On · as the candidate types'/></li>
                        <li><span>Highlight lines in pad</span><Pill isOn={settings?.highlightInEditor}/></li>
                    </ul>
                    <div class='setup-actions'>
                        <button type='button' class='btn' onClick={onOpenHistory}>History</button>
                        <button type='button' class='btn' onClick={onOpenOptions}>Options</button>
                    </div>
                    <p class='hint'>History: every session with its code snapshots. Options: provider, model, API key, auto-analyze and highlighting.</p>
                </Section>
            </div>
        </>
    );
}
