import {unifiedDiff} from '../shared/diff.js';
import {isLineNumber, issueRange} from '../shared/highlights.js';
import {SUMMARY_LABELS, type Issue, type ReviewSummary} from '../shared/types.js';
import {
    day,
    duration,
    formatClockTime,
    formatScore,
    padName,
} from './format.js';
import {timeline} from './session.js';
import type {HistoryReview, HistorySnapshot, Session} from './types.js';

/**
A backtick fence longer than any backtick run in the text, so code containing ``` cannot close it.
*/
export function fence(text: string, info = ''): string {
    const longest = Math.max(0, ...[...text.matchAll(/`+/gu)].map(m => m[0].length));
    const ticks = '`'.repeat(Math.max(3, longest + 1));
    const body = text === '' || text.endsWith('\n') ? text : `${text}\n`;
    return `${ticks}${info}\n${body}${ticks}`;
}

// Info strings may not contain backticks; keep language ids like python, cpp, csharp, c#.
const infoOf = (language: string) => language.replaceAll(/[^\w#+\-.]/gu, '');
// Model text goes on one bullet line.
const inline = (text: string) => text.split('\n').map(l => l.trim()).filter(l => l !== '').join(' ');
const hasText = (text: string | undefined): text is string => text !== undefined && text.trim() !== '';

export function exportFileName(s: Session): string {
    const slug = padName(s.padUrl).split(/[^\w-]/u).filter(part => part !== '').join('-');
    const d = new Date(s.startedAt);
    const hm = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    return `interview-${slug === '' ? 'pad' : slug}-${day(s.startedAt)}-${hm}.md`;
}

function lines(issue: Issue): string {
    const range = issueRange(issue);
    if (range === null) {
        return 'general';
    }

    return range[0] === range[1] ? `line ${range[0]}` : `lines ${range[0]}–${range[1]}`;
}

function reviewMeta(r: HistoryReview, reviewed: HistorySnapshot | undefined): string {
    const meta = [
        reviewed ? `reviewed code v${reviewed.versionId} (${formatClockTime(reviewed.at)})` : '',
        r.model === '' ? '' : `model ${r.model}`,
        r.usage ? `${r.usage.input.toLocaleString('en-US')} tokens in, ${r.usage.output.toLocaleString('en-US')} out` : '',
    ];
    return `_${meta.filter(m => m !== '').join(' · ')}_`;
}

function questionLines(r: HistoryReview): string[] {
    if (r.questions.length === 0) {
        return [];
    }

    const out = ['**Questions to ask**', ''];
    for (const [n, q] of r.questions.entries()) {
        const validLines = [...new Set((q.lines ?? []).filter(l => isLineNumber(l)))].sort((a, b) => a - b);
        const plural = validLines.length > 1 ? 's' : '';
        const where = validLines.length > 0 ? ` (line${plural} ${validLines.join(', ')})` : '';
        out.push(`${n + 1}. ${inline(q.question)}${where}`);
        if (hasText(q.why)) {
            out.push(`   _Why:_ ${inline(q.why)}`);
        }
    }

    out.push('');
    return out;
}

function summaryLines(summary: ReviewSummary | string | undefined): string[] {
    if (typeof summary === 'string') {
        return summary.trim() === '' ? [] : [summary.trim()];
    }

    return summary === undefined || summary === null
        ? []
        : SUMMARY_LABELS.map(([key, label]) => `- **${label}:** ${inline(typeof summary[key] === 'string' ? summary[key] : '')}`);
}

function reviewSection(r: HistoryReview, reviewed: HistorySnapshot | undefined): string[] {
    const issues = r.issues.length === 0
        ? ['None.']
        : r.issues.map(i => `- **${i.severity}** (${i.category}), ${lines(i)}: ${inline(i.message)}`);
    return [
        `### ${formatClockTime(r.at)} — Review: ${formatScore(r.score, r.scale)}`,
        '',
        reviewMeta(r, reviewed),
        '',
        ...summaryLines(r.summary),
        '',
        '**Issues**',
        '',
        ...issues,
        '',
        ...questionLines(r),
    ];
}

function header(s: Session): string[] {
    const end = s.lastActivityAt;
    const final = s.reviews.at(-1);
    const out = [
        `# Interview: ${padName(s.padUrl)}`,
        '',
        `- **Pad:** <${s.padUrl}>`,
        `- **Started:** ${day(s.startedAt)} ${formatClockTime(s.startedAt)}`,
        `- **Ended:** ${day(end)} ${formatClockTime(end)}`,
        `- **Duration:** ${duration(end - s.startedAt)}`,
        ...(s.language === '' ? [] : [`- **Language:** ${s.language}`]),
        `- **Final score:** ${final ? formatScore(final.score, final.scale) : 'not reviewed'}`,
        `- **Snapshots:** ${s.snapshots.length} · **Reviews:** ${s.reviews.length}`,
        '',
    ];
    if (hasText(s.problem)) {
        const quoted = s.problem.trim().split('\n').map(l => (l.trim() === '' ? '>' : `> ${l}`));
        out.push('## Problem statement', '', ...quoted, '');
    }

    return out;
}

/**
The session as Markdown. Timeline: every snapshot gets a diff against the previous one; the full code is
shown for the first snapshot, every reviewed snapshot and the final one (the rest would only repeat it).
*/
export function sessionMarkdown(s: Session): string {
    const out = [...header(s), '## Timeline', ''];
    for (const entry of timeline(s)) {
        if (entry.kind === 'review') {
            out.push(...reviewSection(entry.review, entry.reviewed));
            continue;
        }

        const {snapshot, index, isReviewed, isFinal} = entry;
        const tags = [isReviewed ? 'reviewed' : '', isFinal ? 'final' : ''].filter(t => t !== '');
        const suffix = tags.length > 0 ? ` · ${tags.join(', ')}` : '';
        out.push(`### ${formatClockTime(snapshot.at)} — Code (v${snapshot.versionId})${suffix}`, '');
        if (index === 0 || isFinal || isReviewed) {
            out.push(fence(snapshot.code, infoOf(s.language)), '');
        }

        if (index === 0) {
            continue;
        }

        const diff = unifiedDiff(s.snapshots[index - 1].code, snapshot.code);
        out.push(diff === '' ? '_No line changes._' : fence(diff, 'diff'), '');
    }

    return `${out.join('\n').trimEnd()}\n`;
}
