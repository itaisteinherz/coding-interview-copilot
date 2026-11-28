// All candidate code and model text goes into the DOM as text nodes (textContent), never as HTML.
import {kindOf} from '../shared/highlights.js';
import {
    SUMMARY_LABELS,
    type Issue,
    type Question,
    type ReviewSummary,
} from '../shared/types.js';
import {diffStats, lineDiff, type DiffLine} from './diff.js';
import {
    clock,
    dateTime,
    duration,
    formatScore,
    padName,
} from './format.js';
import {timeline, type TimelineEntry} from './session.js';
import type {
    HistoryReview,
    HistorySnapshot,
    Session,
    SessionMeta,
} from './types.js';

type Child = Node | string;
type SnapshotEntry = Extract<TimelineEntry, {kind: 'snapshot'}>;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, ...children: Child[]): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className !== undefined) {
        node.className = className;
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
            `${m.snapshotCount} snapshot${m.snapshotCount === 1 ? '' : 's'}`,
            `${m.reviewCount} review${m.reviewCount === 1 ? '' : 's'}`,
        ];
        const score = element('span', 'score', m.lastScore === null || m.lastScale === undefined ? '–' : formatScore(m.lastScore, m.lastScale));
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

function diffTable(lines: DiffLine[]): HTMLElement {
    const rows = lines.map(l => {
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

function snapshotEntry(entry: SnapshotEntry, previous: HistorySnapshot | undefined, open: Set<number>): HTMLElement {
    const snap = entry.snapshot;
    const lines = lineDiff(previous?.code ?? '', snap.code);
    const {added, removed} = diffStats(lines);
    const change = previous ? `+${added} −${removed}` : `${snap.code.split('\n').length} lines`;
    const tags = [entry.isReviewed ? 'reviewed' : '', entry.isFinal ? 'final' : ''].filter(t => t !== '');
    const summary = element(
        'summary',
        undefined,
        element('span', 'time', clock(snap.at)),
        ` Code v${snap.versionId} `,
        element('span', 'muted', change),
        ...tags.map(t => element('span', `tag ${t}`, t)),
    );
    const details = element('details', 'entry snapshot', summary);
    details.dataset.seq = String(snap.seq);
    let isBuilt = false;
    const build = () => {
        if (isBuilt) {
            return;
        }

        isBuilt = true; // Built on first open: long sessions keep a light DOM
        details.append(diffTable(previous ? lines : lines.map(l => ({...l, op: 'same' as const}))));
    };

    details.addEventListener('toggle', () => {
        if (details.open) {
            open.add(snap.seq);
            build();
        } else {
            open.delete(snap.seq);
        }
    });
    if (open.has(snap.seq)) {
        build();
        details.open = true;
    }

    return details;
}

function issueLines(line: number | null, endLine: number | null): string {
    if (line === null) {
        return 'general';
    }

    return endLine !== null && endLine !== line ? `L${line}–${endLine}` : `L${line}`;
}

const issueItem = (i: Issue) => element(
    'li',
    undefined,
    element('span', `sev ${kindOf(i)}`, i.severity),
    element('span', 'muted', ` ${issueLines(i.line, i.endLine)} · ${i.category} `),
    i.message,
);

function questionItem(q: Question): HTMLElement {
    const li = element('li', undefined, q.question);
    if (q.why.trim() !== '') {
        li.append(element('div', 'muted', q.why));
    }

    return li;
}

function summaryList(summary: ReviewSummary | string | undefined): HTMLElement {
    // Sessions saved before v0.6.0 stored a single free-text summary string.
    if (typeof summary === 'string') {
        return element('p', undefined, summary);
    }

    if (summary === undefined || summary === null) {
        return element('p', undefined, '');
    }

    const items = SUMMARY_LABELS.map(([key, label]) => {
        const text = typeof summary[key] === 'string' ? summary[key] : '';
        const name = element('b', undefined, `${label}: `);
        return element('li', undefined, name, text);
    });
    return element('ul', 'summary', ...items);
}

function reviewEntry(r: HistoryReview, reviewed: HistorySnapshot | undefined): HTMLElement {
    const meta = [
        reviewed ? `on v${reviewed.versionId} (${clock(reviewed.at)})` : '',
        r.model,
        r.usage ? `${r.usage.input.toLocaleString('en-US')} in / ${r.usage.output.toLocaleString('en-US')} out tokens` : '',
    ].filter(m => m !== '');

    const time = element('span', 'time', clock(r.at));
    const score = element('span', 'score', formatScore(r.score, r.scale));
    const section = element('section', 'entry review', element('h3', undefined, time, ' Review ', score), element('p', 'muted', meta.join(' · ')));
    section.append(summaryList(r.summary));

    if (r.issues.length > 0) {
        section.append(element('h4', undefined, `Issues (${r.issues.length})`), element('ul', 'issues', ...r.issues.map(i => issueItem(i))));
    }

    if (r.questions.length > 0) {
        section.append(element('h4', undefined, 'Questions'), element('ol', 'questions', ...r.questions.map(q => questionItem(q))));
    }

    return section;
}

export type SessionHandlers = {onExport: () => void; onDelete: () => void};

function sessionHeader(s: Session, handlers: SessionHandlers): HTMLElement {
    const final = s.reviews.at(-1);
    const facts = [
        `${dateTime(s.startedAt)} – ${clock(s.lastActivityAt).slice(0, 5)}`,
        duration(s.lastActivityAt - s.startedAt),
        s.language,
        `${s.snapshots.length} snapshots`,
        `${s.reviews.length} reviews`,
        final ? `final score ${formatScore(final.score, final.scale)}` : 'not reviewed',
    ].filter(f => f !== '');
    const title = element('div', undefined, element('h2', undefined, padName(s.padUrl)), element('p', 'muted url', s.padUrl), element('p', 'muted', facts.join(' · ')));
    const actions = element('div', 'actions', button('Export Markdown', 'primary', handlers.onExport), button('Delete session', 'danger', handlers.onDelete));
    return element('header', 'detail-head', title, actions);
}

/**
The selected session: header with actions, then the timeline (snapshots and reviews by time).
`open` holds the snapshot seqs whose code is expanded; it survives re-renders.
*/
export function renderSession(container: HTMLElement, s: Session, handlers: SessionHandlers, open: Set<number>): void {
    const parts: HTMLElement[] = [sessionHeader(s, handlers)];
    if (s.problem.trim() !== '') {
        const summary = element('summary', undefined, 'Problem statement');
        parts.push(element('details', 'problem', summary, element('p', 'pre', s.problem)));
    }

    const nodes = timeline(s).map(entry => (entry.kind === 'review'
        ? reviewEntry(entry.review, entry.reviewed)
        : snapshotEntry(entry, s.snapshots[entry.index - 1], open)));
    parts.push(element('div', 'timeline', ...nodes));
    container.replaceChildren(...parts);
}

/**
Snapshots expanded when a session is first shown: the reviewed ones and the final one.
*/
export function defaultOpen(s: Session): Set<number> {
    const open = new Set(s.reviews.map(r => r.snapshotSeq));
    const last = s.snapshots.at(-1);
    if (last) {
        open.add(last.seq);
    }

    return open;
}
