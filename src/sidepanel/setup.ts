import type {PanelState, Usage} from '../shared/types.js';
import {element} from './dom.js';
import {lineCount, seconds, shortTime} from './ui.js';
import {currentEntry, reviewNumber} from './view.js';

export type PanelSettings = {autoAnalyze: boolean; highlightInEditor: boolean};

export type SetupOptions = {
    settings?: PanelSettings | null;
    onOpenHistory?: () => void;
    onOpenOptions?: () => void;
};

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

function kv(rows: Array<[string, string, string?]>): HTMLElement {
    const dl = element('dl', 'kv');
    for (const [key, value, title] of rows) {
        const dd = element('dd', undefined, value);
        if (title !== undefined) {
            dd.title = title;
        }

        dl.append(element('dt', undefined, key), dd);
    }

    return dl;
}

function section(title: string, from?: string): HTMLElement {
    const box = element('section', 'setup-section');
    const h = element('h2', 'section-title', title);
    if (from !== undefined) {
        h.append(' ', element('span', 'from', from));
    }

    box.append(h);
    return box;
}

function pill(isOn: boolean | undefined, onText = 'On'): HTMLElement {
    return isOn === undefined ? element('span', 'pill', '…') : element('span', isOn ? 'pill on' : 'pill', isOn ? onText : 'Off');
}

function iconButton(label: string, onClick?: () => void): HTMLButtonElement {
    const button = element('button', 'btn', label);
    button.type = 'button';
    button.addEventListener('click', () => {
        onClick?.();
    });
    return button;
}

/**
The Setup tab below the problem statement: the last review's model, timing and tokens, this tab's totals, and the
two settings that shape the panel (read-only; they are changed in Options). Model and tokens appear only here.
*/
export function renderSetup(root: HTMLElement, state: PanelState, options: SetupOptions = {}): void {
    const {review} = state;
    const last = section('Last review', review ? `#${reviewNumber(state)}` : undefined);
    if (review) {
        const duration = currentEntry(state)?.durationMs;
        const reviewed = [shortTime(review.reviewedAt), duration === undefined ? '' : `took ${seconds(duration)} s`, `${lineCount(review.reviewedCode ?? '')} lines`]
            .filter(Boolean).join(' · ');
        const {usage} = review;
        const tokens: Array<[string, string]> = usage
            ? [['Sent', tokensText(usage.input, usage.cached, 'cached')], ['Received', tokensText(usage.output, usage.reasoning, 'thinking')]]
            : [['Tokens', 'Not reported by the provider']];
        const rows: Array<[string, string, string?]> = [
            ['Model', review.servedBy.split('/').at(-1) ?? review.servedBy, review.servedBy],
            ['Reviewed', reviewed, `Reviewed version v${review.reviewedVersionId}`],
            ...tokens,
        ];

        last.append(kv(rows));
    } else {
        last.append(element('p', 'hint', 'No review yet.'));
    }

    const session = section('This session');
    const count = state.timeline.at(-1)?.seq ?? (review ? 1 : 0);
    if (count > 0) {
        const first = state.timeline[0]?.reviewedAt ?? review?.reviewedAt;
        const rows: Array<[string, string, string?]> = [['Reviews', `${count}${first === undefined ? '' : `, since ${shortTime(first)}`}`]];
        const total = state.totalUsage;
        if (total) {
            const full = `${exact(total.input)} sent (${exact(total.cached)} cached) · ${exact(total.output)} received (${exact(total.reasoning)} thinking)`;
            rows.push(['Tokens', `${compact(total.input)} sent · ${compact(total.output)} received`, full]);
        }

        session.append(kv(rows));
    } else {
        session.append(element('p', 'hint', 'No reviews in this tab yet.'));
    }

    const settings = section('Settings');
    const list = element('ul', 'settings');
    const auto = element('li');
    auto.append(element('span', undefined, 'Auto-analyze'), pill(options.settings?.autoAnalyze, 'On · as the candidate types'));
    const highlight = element('li');
    highlight.append(element('span', undefined, 'Highlight lines in pad'), pill(options.settings?.highlightInEditor));
    list.append(auto, highlight);
    const actions = element('div', 'setup-actions');
    actions.append(iconButton('History', options.onOpenHistory), iconButton('Options', options.onOpenOptions));
    settings.append(
        list,
        actions,
        element('p', 'hint', 'History: every session with its code snapshots. Options: provider, model, API key, auto-analyze and highlighting.'),
    );
    root.replaceChildren(last, session, settings);
}

/**
The problem statement field: shows the worker's text unless the user is typing in it; hidden without a pad.
*/
export function syncProblem(field: HTMLElement, problem: HTMLTextAreaElement, state: PanelState): void {
    const isFocused = problem.ownerDocument.activeElement === problem;
    if (!isFocused && problem.value !== state.problem) {
        problem.value = state.problem;
    }

    field.hidden = state.status === 'no-pad' || state.status === 'no-editor';
}
