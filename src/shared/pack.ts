import type {ScoreScale} from './score.js';

/**
One interview problem from a question pack, with what the interviewer knows about it. A pack is a Markdown file
with one or more problems; each is stored, listed and picked on its own.
*/
export type Pack = {
    id: string;
    title: string;
    /**
    The name of the file it was imported from, without `.md`; absent for problems imported before packs could hold several.
    */
    source?: string;
    problem: string;
    reference: string;
    pitfalls: string[];
    hints: string[];
    /**
    Rubric text by whole score, 0 to 100.
    */
    scoring: Partial<Record<number, string>>;
    questions: string[];
};

/**
The longest one problem may be.
*/
export const MAX_PACK_CHARS = 50_000;
/**
The longest pack file may be.
*/
export const MAX_FILE_CHARS = 500_000;

const FENCE = /^\s*(?:```|~~~)/u;
const LIST_ITEM = /^\s*(?:[*+-]|\d+[).])\s(?<text>.*)$/u;
const SCORING_LINE = /^(?:[*+-]\s+)?(?<score>\d+)\s*:(?<text>.*)$/u;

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
Lines `N: text` or `- N: text`, N a whole number from 0 to 100; blank lines are skipped, any other line is an error.
*/
function parseScoring(lines: string[]): {rubric: Pack['scoring']} | {error: string} {
    const rubric: Pack['scoring'] = {};
    for (const raw of lines) {
        const line = raw.trim();
        if (line === '') {
            continue;
        }

        const groups = SCORING_LINE.exec(line)?.groups;
        if (!groups || Number(groups.score) > 100) {
            return {error: `Scoring line '${line}' must start with a whole score from 0 to 100.`};
        }

        rubric[Number(groups.score)] = groups.text.trim();
    }

    return {rubric};
}

const TITLE = /^# \S/u;

/**
A pack file's problems, as Markdown: each starts at a `# Title` line outside a code fence and runs to the next.
Text before the first title is dropped; a file with no title comes back whole, so parsing reports the missing title.
*/
export function splitProblems(markdown: string): string[] {
    const problems: string[][] = [];
    let isInFence = false;
    for (const line of markdown.split(/\r?\n/u)) {
        if (!isInFence && TITLE.test(line)) {
            problems.push([]);
        } else if (FENCE.test(line)) {
            isInFence = !isInFence;
        }

        problems.at(-1)?.push(line);
    }

    return problems.length === 0 ? [markdown] : problems.map(lines => lines.join('\n'));
}

/**
Parses one problem. `# ` is the title, `## ` starts a section (case-insensitive; unknown ones are ignored).
Headings inside code fences are text, so a reference solution may contain `# comments`.
*/
export function parsePack(markdown: string, id: string): Pack | {error: string} {
    if (markdown.length > MAX_PACK_CHARS) {
        return {error: 'It is longer than 50,000 characters.'};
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
        return {error: 'It has no \'## Problem\' section.'};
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

/**
True when the pack's rubric has a score outside `scale`, which a review cannot give.
*/
export function isRubricOutside(pack: Pack, scale: ScoreScale): boolean {
    return Object.keys(pack.scoring).map(Number).some(n => n < scale.min || n > scale.max);
}
