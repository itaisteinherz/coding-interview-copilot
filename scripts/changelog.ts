/**
Release notes from the commits between two tags, grouped by Conventional Commit type.

CLI (used by .github/workflows/release.yml):
    npx tsx scripts/changelog.ts <tag> [<previous tag>] > notes.md
With no previous tag, every commit reachable from <tag> is listed.
*/
import {execFileSync} from 'node:child_process';
import process from 'node:process';
import {pathToFileURL} from 'node:url';

export type Commit = {sha: string; subject: string; body?: string};

const SECTIONS: Array<[string, string[]]> = [
    ['Features', ['feat']],
    ['Fixes', ['fix']],
    ['Performance', ['perf']],
    ['Refactoring', ['refactor']],
    ['Documentation', ['docs']],
    ['Tests', ['test']],
    ['Maintenance', ['chore', 'ci', 'build', 'style', 'revert']],
];

const HEADER = /^(?<type>[a-z]+)(?:\((?<scope>[^)]+)\))?(?<bang>!)?: *(?<text>\S.*)$/u;

type Entry = {line: string; breaking: boolean};

function entryFor(c: Commit, repoUrl: string | undefined): {section: string; entry: Entry} {
    const short = c.sha.slice(0, 7);
    const link = repoUrl !== undefined && repoUrl !== '' ? `[${short}](${repoUrl}/commit/${c.sha})` : short;
    const m = HEADER.exec(c.subject.trim());
    const isBreakingFooter = /^BREAKING[ -]CHANGE:/mu.test(c.body ?? '');
    if (!m?.groups) {
        return {section: 'Other', entry: {line: `- ${c.subject.trim()} (${link})`, breaking: isBreakingFooter}};
    }

    const {type, scope, bang, text} = m.groups;
    const section = SECTIONS.find(([, types]) => types.includes(type))?.[0] ?? 'Other';
    const scoped = scope !== undefined && scope !== '' ? `**${scope}:** ` : '';
    return {section, entry: {line: `- ${scoped}${text.trim()} (${link})`, breaking: bang === '!' || isBreakingFooter}};
}

export function renderChangelog(
    commits: Commit[],
    options: {tag: string; previousTag?: string; repoUrl?: string},
): string {
    const groups = new Map<string, Entry[]>();
    for (const c of commits) {
        // Merge commits only repeat what their branch commits already say.
        if (/^Merge (?:pull request|branch|remote-tracking branch) /u.test(c.subject)) {
            continue;
        }

        const {section, entry} = entryFor(c, options.repoUrl);
        groups.set(section, [...groups.get(section) ?? [], entry]);
    }

    const out: string[] = [];
    const breaking = [...groups.values()].flat().filter(item => item.breaking);
    if (breaking.length > 0) {
        out.push('### ⚠ Breaking changes', '', ...breaking.map(item => item.line), '');
    }

    for (const name of [...SECTIONS.map(([n]) => n), 'Other']) {
        const entries = groups.get(name);
        if (entries && entries.length > 0) {
            out.push(`### ${name}`, '', ...entries.map(item => item.line), '');
        }
    }

    if (out.length === 0) {
        out.push('No changes.', '');
    }

    if (options.repoUrl !== undefined && options.repoUrl !== '' && options.previousTag !== undefined && options.previousTag !== '') {
        out.push(`**Full changelog:** ${options.repoUrl}/compare/${options.previousTag}...${options.tag}`, '');
    }

    return out.join('\n');
}

const SEP = '\u{1F}';
const END = '\u{1E}';

export function parseGitLog(raw: string): Commit[] {
    return raw
        .split(END)
        .map(record => record.replace(/^\n+/u, ''))
        .filter(record => record.trim() !== '')
        .map(record => {
            const [sha = '', subject = '', body = ''] = record.split(SEP);
            return {sha: sha.trim(), subject, body: body.trim()};
        });
}

function main(argv: string[]): void {
    const [tag, previousTag] = argv;
    if (tag === undefined || tag === '') {
        throw new Error('usage: changelog.ts <tag> [<previous tag>]');
    }

    const range = previousTag !== undefined && previousTag !== '' ? `${previousTag}..${tag}` : tag;
    const raw = execFileSync('git', ['log', '--no-merges', `--format=%H${SEP}%s${SEP}%b${END}`, range], {encoding: 'utf8'});
    const {GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo} = process.env;
    const repoUrl = server !== undefined && server !== '' && repo !== undefined && repo !== '' ? `${server}/${repo}` : undefined;
    process.stdout.write(renderChangelog(parseGitLog(raw), {tag, previousTag, repoUrl}));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main(process.argv.slice(2));
}
