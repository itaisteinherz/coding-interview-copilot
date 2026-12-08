import {SETTINGS_KEY, getSettings} from '../settings.js';
import {createHistoryPage, downloadText} from './page.js';
import {createLock, INDEX_KEY, SESSION_PREFIX} from './storage.js';

const $ = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#${id}`)!;

// eslint-disable-next-line unicorn/no-optional-chaining-on-undeclared-variable -- the typeof check guards the bare `chrome` reference
if (typeof chrome !== 'undefined' && Boolean(chrome.storage?.local)) {
    const page = createHistoryPage({
        storage: chrome.storage.local,
        lock: createLock(),
        list: $('sessions'),
        detail: $('detail'),
        deleteAll: $<HTMLButtonElement>('deleteAll'),
        status: $('status'),
        // eslint-disable-next-line no-alert -- a native confirm is the right weight for "delete this session?"
        confirm: message => globalThis.confirm(message),
        download: downloadText,
        copyCode: async code => navigator.clipboard.writeText(code),
        async isRecording() {
            const settings = await getSettings();
            return settings.recordHistory;
        },
        initialId: new URLSearchParams(location.search).get('session') ?? undefined,
        initialPad: new URLSearchParams(location.search).get('pad') ?? undefined,
    });
    // Live while an interview is running: the worker's writes show up as they land.
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && Object.keys(changes).some(k => k === INDEX_KEY || k === SETTINGS_KEY || k.startsWith(SESSION_PREFIX))) {
            void page.refresh();
        }
    });
    void page.refresh();
}
