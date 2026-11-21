import {parsePack, type Pack} from './shared/pack.js';

type StoredPack = {id: string; markdown: string};

const KEY = 'packs';

async function stored(): Promise<StoredPack[]> {
    const got = await chrome.storage.local.get(KEY);
    const list = got[KEY] as StoredPack[] | undefined;
    return Array.isArray(list) ? list : [];
}

/**
The imported packs, in import order. The Markdown is parsed on every read; entries that no longer parse are skipped.
*/
export async function getPacks(): Promise<Pack[]> {
    const packs: Pack[] = [];
    for (const {id, markdown} of await stored()) {
        const pack = parsePack(markdown, id);
        if (!('error' in pack)) {
            packs.push(pack);
        }
    }

    return packs;
}

/**
Stores the pack under a new id if it parses; otherwise returns the parser's error and stores nothing.
*/
export async function addPack(markdown: string): Promise<Pack | {error: string}> {
    const pack = parsePack(markdown, crypto.randomUUID());
    if ('error' in pack) {
        return pack;
    }

    await chrome.storage.local.set({[KEY]: [...await stored(), {id: pack.id, markdown}]});
    return pack;
}

export async function removePack(id: string): Promise<void> {
    const list = await stored();
    await chrome.storage.local.set({[KEY]: list.filter(p => p.id !== id)});
}
