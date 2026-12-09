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
    Scoring guidelines in the author's words; '' when the pack has none.
    */
    scoring: string;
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

const FENCE = /^\s*(?<fence>`{3,}|~{3,})/u;
const LIST_ITEM = /^\s*(?:[*+-]|\d+[).])\s(?<text>.*)$/u;

type OpenFence = {char: string; length: number} | null;

/**
Updates CommonMark fenced-code state: a fence closes only on a line with the same fence character,
at least as many characters, and no info string.
*/
function nextFence(open: OpenFence, line: string): OpenFence {
    const match = FENCE.exec(line);
    if (!match?.groups) {
        return open;
    }

    const {fence} = match.groups;
    const rest = line.slice(match[0].length);
    if (open === null) {
        return fence.startsWith('`') && rest.includes('`') ? null : {char: fence[0], length: fence.length};
    }

    return fence.startsWith(open.char) && fence.length >= open.length && rest.trim() === '' ? null : open;
}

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

const TITLE = /^# +\S/u;

/**
A pack file's problems, as Markdown: each starts at a `# Title` line outside a code fence and runs to the next.
Text before the first title is dropped; a file with no title comes back whole, so parsing reports the missing title.
*/
export function splitProblems(markdown: string): string[] {
    const problems: string[][] = [];
    let openFence: OpenFence = null;
    for (const line of markdown.split(/\r?\n/u)) {
        if (openFence === null && TITLE.test(line)) {
            problems.push([]);
        } else {
            openFence = nextFence(openFence, line);
        }

        problems.at(-1)?.push(line);
    }

    return problems.length === 0 ? [markdown] : problems.map(lines => lines.join('\n'));
}

/**
Parses one problem. `# ` is the title, `## ` starts a section (case-insensitive; unknown ones are ignored).
Headings inside code fences are text, so a reference solution may contain `# comments`.
*/
export function parsePack(markdown: string, id: string): Pack | {error: string; title?: string} {
    let title: string | undefined;
    const sections = new Map<string, string[]>();
    let current: string[] | undefined;
    let openFence: OpenFence = null;
    for (const line of markdown.split(/\r?\n/u)) {
        if (openFence === null && line.startsWith('## ')) {
            const name = line.slice(3).trim().toLowerCase();
            current = sections.get(name) ?? [];
            sections.set(name, current);
            continue;
        }

        if (title === undefined && openFence === null && line.startsWith('# ')) {
            const heading = line.slice(2).trim();
            title = heading === '' ? undefined : heading; // An empty `# ` line is not the title
            continue;
        }

        openFence = nextFence(openFence, line);
        current?.push(line);
    }

    if (markdown.length > MAX_PACK_CHARS) {
        return {error: 'It is longer than 50,000 characters.', ...(title !== undefined && {title})};
    }

    if (title === undefined) {
        return {error: 'The pack has no title (a line starting with \'# \').'};
    }

    const text = (name: string) => (sections.get(name) ?? []).join('\n').trim();
    const problem = text('problem');
    if (problem === '') {
        return {error: 'It has no \'## Problem\' section.', title};
    }

    return {
        id,
        title,
        problem,
        reference: text('reference solution'),
        pitfalls: listItems(sections.get('pitfalls') ?? []),
        hints: listItems(sections.get('hints') ?? []),
        scoring: text('scoring'),
        questions: listItems(sections.get('questions') ?? []),
    };
}
