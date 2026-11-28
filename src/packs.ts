import {noop} from './shared/noop.js';
import {
    MAX_FILE_CHARS,
    parsePack,
    splitProblems,
    type Pack,
} from './shared/pack.js';

/**
One stored problem: its own Markdown, and the file it came from.
*/
type StoredPack = {id: string; markdown: string; source?: string};

export const PACKS_KEY = 'packs';

async function stored(): Promise<StoredPack[]> {
    const got = await chrome.storage.local.get(PACKS_KEY);
    const list = got[PACKS_KEY] as StoredPack[] | undefined;
    return Array.isArray(list) ? list : [];
}

/**
The imported problems, in import order. The Markdown is parsed on every read; entries that no longer parse are skipped.
*/
export async function getPacks(): Promise<Pack[]> {
    const packs: Pack[] = [];
    for (const {id, markdown, source} of await stored()) {
        const pack = parsePack(markdown, id);
        if (!('error' in pack)) {
            packs.push(source === undefined ? pack : {...pack, source});
        }
    }

    return packs;
}

// Serializes pack writes from one page so rapid imports/deletes never clobber each other.
let packQueue: Promise<void> = Promise.resolve();

function enqueuePackWrite(write: () => Promise<void>): Promise<void> {
    const next = packQueue.then(write);
    packQueue = next.catch(noop);
    return next;
}

/**
Stores every problem in a pack file, each under a new id, or none of them: if one does not parse, the error names it.
`source` is the file's name; `.md` is dropped.
*/
export async function addPacks(markdown: string, source?: string): Promise<Pack[] | {error: string}> {
    if (markdown.length > MAX_FILE_CHARS) {
        return {error: 'The file is longer than 500,000 characters.'};
    }

    const name = source?.replace(/\.(?:md|markdown)$/iu, '');
    const problems = splitProblems(markdown);
    const added: Array<{pack: Pack; entry: StoredPack}> = [];
    for (const [index, text] of problems.entries()) {
        const pack = parsePack(text, crypto.randomUUID());
        if ('error' in pack) {
            const title = /^# (?<title>.+)$/mu.exec(text)?.groups?.title.trim();
            const which = title === undefined ? '' : `${problems.length > 1 ? `Problem ${index + 1}, ` : ''}"${title}": `;
            return {error: `${which}${pack.error}`};
        }

        added.push({pack: name === undefined ? pack : {...pack, source: name}, entry: {id: pack.id, markdown: text, ...(name !== undefined && {source: name})}});
    }

    await enqueuePackWrite(async () => {
        await chrome.storage.local.set({[PACKS_KEY]: [...await stored(), ...added.map(a => a.entry)]});
    });
    return added.map(a => a.pack);
}

export async function removePack(id: string): Promise<void> {
    return enqueuePackWrite(async () => {
        const list = await stored();
        await chrome.storage.local.set({[PACKS_KEY]: list.filter(p => p.id !== id)});
    });
}
