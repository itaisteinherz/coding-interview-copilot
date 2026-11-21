/**
A question pack: one interview problem with what the interviewer knows about it, imported as Markdown.
*/
export type Pack = {
    id: string;
    title: string;
    problem: string;
    reference: string;
    pitfalls: string[];
    hints: string[];
    scoring: Partial<Record<1 | 2 | 3 | 4 | 5 | 6, string>>;
    questions: string[];
};

export const MAX_PACK_CHARS = 50_000;

const FENCE = /^\s*(?:```|~~~)/u;
const LIST_ITEM = /^\s*(?:[*+-]|\d+[).])\s(?<text>.*)$/u;
const SCORING_LINE = /^(?:[*+-]\s+)?(?<score>[1-6])\s*:(?<text>.*)$/u;

/**
List items in order; an indented line that is not an item continues the one before it.
*/
function listItems(lines: string[]): string[] {
    const items: string[] = [];
    for (const line of lines) {
        const item = LIST_ITEM.exec(line)?.groups?.text;
        if (item !== undefined) {
            items.push(item.trim());
        } else if (line.trim() !== '' && items.length > 0 && /^\s/u.test(line)) {
            items[items.length - 1] += ` ${line.trim()}`;
        }
    }

    return items.filter(Boolean);
}

/**
Lines `N: text` or `- N: text`, N from 1 to 6; blank lines are skipped, any other line is an error.
*/
function parseScoring(lines: string[]): {rubric: Pack['scoring']} | {error: string} {
    const rubric: Pack['scoring'] = {};
    for (const raw of lines) {
        const line = raw.trim();
        if (line === '') {
            continue;
        }

        const groups = SCORING_LINE.exec(line)?.groups;
        if (!groups) {
            return {error: `Scoring line '${line}' must start with a score from 1 to 6.`};
        }

        rubric[Number(groups.score) as keyof Pack['scoring']] = groups.text.trim();
    }

    return {rubric};
}

/**
Parses a pack. `# ` is the title, `## ` starts a section (case-insensitive; unknown ones are ignored).
Headings inside code fences are text, so a reference solution may contain `# comments`.
*/
export function parsePack(markdown: string, id: string): Pack | {error: string} {
    if (markdown.length > MAX_PACK_CHARS) {
        return {error: 'The pack is longer than 50,000 characters.'};
    }

    let title: string | undefined;
    const sections = new Map<string, string[]>();
    let current: string[] | undefined;
    let isInFence = false;
    for (const line of markdown.split(/\r?\n/u)) {
        if (!isInFence && line.startsWith('## ')) {
            const name = line.slice(3).trim().toLowerCase();
            current = sections.get(name) ?? [];
            sections.set(name, current);
            continue;
        }

        if (title === undefined && !isInFence && line.startsWith('# ')) {
            const heading = line.slice(2).trim();
            title = heading === '' ? undefined : heading; // An empty `# ` line is not the title
            continue;
        }

        if (FENCE.test(line)) {
            isInFence = !isInFence;
        }

        current?.push(line);
    }

    if (title === undefined) {
        return {error: 'The pack has no title (a line starting with \'# \').'};
    }

    const text = (name: string) => (sections.get(name) ?? []).join('\n').trim();
    const problem = text('problem');
    if (problem === '') {
        return {error: 'The pack has no \'## Problem\' section.'};
    }

    const scoring = parseScoring(sections.get('scoring') ?? []);
    if ('error' in scoring) {
        return scoring;
    }

    return {
        id,
        title,
        problem,
        reference: text('reference solution'),
        pitfalls: listItems(sections.get('pitfalls') ?? []),
        hints: listItems(sections.get('hints') ?? []),
        scoring: scoring.rubric,
        questions: listItems(sections.get('questions') ?? []),
    };
}
