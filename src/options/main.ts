import {isBuiltinPattern, toMatchPattern} from '../background/origins.js';
import {
    checkKey,
    isMissingKey,
    listModels,
    type ReviewError,
} from '../review/client.js';
import {errorHeadline} from '../sidepanel/view.js';
import {addPacks, getPacks, removePack} from '../packs.js';
import {
    PROVIDER_PRESETS,
    activeApiKey,
    getSettings,
    isLocal,
    originOf,
    saveSettings,
    updateSettings,
    REASONING_EFFORTS,
    type ReasoningEffort,
} from '../settings.js';
import {noop} from '../shared/noop.js';
import {bindSettingCheckbox} from './checkboxes.js';
import {OTHER_MODEL, buildModelOptions, withoutSnapshots} from './models.js';
import {bindScoreScale} from './scale.js';
import {localPermissionPattern, syncBaseUrlField, syncKeyField} from './provider.js';

const $ = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#${id}`)!;
const setMessage = (id: string, text: string, cls = '') => {
    const element = $(id);
    element.textContent = text;
    element.className = `msg ${cls}`.trim();
};

type PresetKey = keyof typeof PROVIDER_PRESETS;
const presetFor = (baseUrl: string): PresetKey | 'custom' =>
    (Object.keys(PROVIDER_PRESETS) as PresetKey[]).find(k => PROVIDER_PRESETS[k].baseUrl === baseUrl) ?? 'custom';

const BAD_BASE_URL = 'Base URL must be a valid https:// URL (http:// only for localhost).';

/**
Base URLs must be parseable and https, except for a server on this computer; returns the cleaned URL or null.
*/
function cleanBaseUrl(v: string): string | null {
    try {
        const u = new URL(v.trim());
        // eslint-disable-next-line regexp/no-super-linear-move -- input is one user-typed URL; the quadratic worst case is irrelevant
        return u.protocol === 'https:' || (u.protocol === 'http:' && isLocal(u.href)) ? v.trim().replace(/\/+$/u, '') : null;
    } catch {
        return null;
    }
}

/**
The model the form currently points at: the dropdown choice, or the typed id under "Other".
*/
function currentModel(): string {
    const choice = $<HTMLSelectElement>('model').value;
    return choice === OTHER_MODEL ? $<HTMLInputElement>('modelCustom').value.trim() : choice;
}

function renderModels(available: string[] | null, saved: string): void {
    const {options, selected} = buildModelOptions(available, saved);
    const select = $<HTMLSelectElement>('model');
    select.replaceChildren(...options.map(o => new Option(o.label, o.value)));
    select.value = selected;
    const custom = $<HTMLInputElement>('modelCustom');
    custom.hidden = selected !== OTHER_MODEL;
    if (selected === OTHER_MODEL) {
        custom.value = saved;
    }

    // What the dropdown shows is what reviews use.
    if (selected !== OTHER_MODEL && selected !== saved) {
        void saveSettings({model: selected});
    }
}

/**
"API key rejected: 401 Incorrect API key provided…": the side panel's headline for the kind of failure, then the provider's words.
*/
export function failureText(error: ReviewError): string {
    const message = error.message.trim();
    return message === '' ? `${errorHeadline(error)}.` : `${errorHeadline(error)}: ${message}${/[!.?]$/u.test(message) ? '' : '.'}`;
}

// The latest base-URL change still swapping the key field to the new origin's key. Anything that reads the URL and key
// fields (Test key, the model list) waits for it, so the previous provider's key never goes to the new URL.
let baseUrlChange: Promise<unknown> = Promise.resolve();

function trackBaseUrlChange(change: Promise<void>): Promise<void> {
    baseUrlChange = change.catch(noop);
    return change;
}

async function baseUrlSettled(): Promise<void> {
    let seen: Promise<unknown>;
    do {
        seen = baseUrlChange;
        // eslint-disable-next-line no-await-in-loop -- a newer change may start while waiting; wait for that one too
        await seen;
    } while (seen !== baseUrlChange);
}

// Bumped on every refresh so a slow response for a previous provider/key can't overwrite a newer one.
let modelRequest = 0;

async function refreshModels(saved = currentModel()): Promise<void> {
    const request = ++modelRequest;
    await baseUrlSettled();
    if (request !== modelRequest) {
        return;
    }

    const baseUrl = cleanBaseUrl($<HTMLInputElement>('baseUrl').value);
    const apiKey = $<HTMLInputElement>('apiKey').value.trim();
    if (baseUrl === null || isMissingKey({apiKey, baseUrl})) {
        renderModels(null, saved);
        setMessage('modelMsg', 'Add a valid base URL and API key to load the available models.');
        return;
    }

    setMessage('modelMsg', 'Loading models...');
    const result = await listModels({apiKey, baseUrl});
    if (request !== modelRequest) {
        return;
    }

    if ('kind' in result) {
        renderModels(null, saved);
        setMessage('modelMsg', `Couldn't load models. ${failureText(result)} You can still type an id under "Other".`, 'error');
        return;
    }

    renderModels(result.models, saved);
    const shown = withoutSnapshots(result.models, saved).length;
    setMessage('modelMsg', shown > 0 ? `${shown} models available.` : 'The provider listed no text models; type an id under "Other".');
}

async function saveKeyFor(baseUrl: string, key: string): Promise<void> {
    await updateSettings(s => {
        const apiKeys = {...s.apiKeys};
        if (key === '') {
            // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- apiKeys is a plain origin-keyed record
            delete apiKeys[originOf(baseUrl)];
        } else {
            apiKeys[originOf(baseUrl)] = key;
        }

        return {apiKeys};
    });
}

/**
Switching provider/base URL: persist it and show the key stored for the new origin (never the old one).
*/
async function applyBaseUrl(url: string, model?: string): Promise<void> {
    await saveSettings(model === undefined ? {baseUrl: url} : {baseUrl: url, model});
    $<HTMLInputElement>('apiKey').value = activeApiKey(await getSettings());
    syncKeyFieldTo(url);
}

function syncKeyFieldTo(baseUrl: string): void {
    syncKeyField({
        label: $('apiKeyLabel'), input: $<HTMLInputElement>('apiKey'), test: $<HTMLButtonElement>('test'), note: $('localNote'),
    }, baseUrl);
}

// Monotonic id so an older local-permission prompt that resolves after a provider switch is ignored.
let localAccessRequest = 0;

/**
Local servers are not in the manifest's host permissions, so the browser asks for each one.
Called first in the user's gesture, which the permission prompt needs. Returns true when access is granted
(or no permission is needed); on refusal or a non-gesture event (such as blur), offers an explicit button.
*/
// eslint-disable-next-line unicorn/consistent-boolean-name -- an action that reports whether access was granted, not a predicate
async function requestLocalAccess(url: string): Promise<boolean> {
    const pattern = localPermissionPattern(url);
    if (pattern === null) {
        localAccessRequest++;
        return true;
    }

    const request = ++localAccessRequest;
    const {permissions} = chrome;
    const isAlreadyGranted = typeof permissions.contains === 'function'
        ? await permissions.contains({origins: [pattern]}).catch(() => false)
        : false;
    if (request !== localAccessRequest) {
        return false;
    }

    if (isAlreadyGranted) {
        setMessage('baseUrlMsg', '');
        return true;
    }

    let isGranted = false;
    try {
        isGranted = await permissions.request({origins: [pattern]});
    } catch {
        // No user gesture or a bad pattern: reported below with a clickable button.
    }

    if (request !== localAccessRequest || cleanBaseUrl($<HTMLInputElement>('baseUrl').value) !== url) {
        return false;
    }

    if (isGranted) {
        setMessage('baseUrlMsg', '');
        return true;
    }

    const message = $('baseUrlMsg');
    message.className = 'msg error';
    const allow = document.createElement('button');
    allow.type = 'button';
    allow.textContent = 'Allow access';
    allow.addEventListener('click', () => {
        void requestLocalAccess(url).then(async isAllowed => {
            if (!isAllowed) {
                return;
            }

            const s = await getSettings();
            await refreshModels(s.model);
        });
    });
    message.replaceChildren(`Allow access to ${pattern} so the extension can reach the local app. `, allow);
    return false;
}

// eslint-disable-next-line unicorn/consistent-boolean-name -- an action that reports whether it saved, not a predicate
async function saveBaseUrl(): Promise<boolean> {
    const url = cleanBaseUrl($<HTMLInputElement>('baseUrl').value);
    if (url === null) {
        setMessage('baseUrlMsg', BAD_BASE_URL, 'error');
        return false;
    }

    setMessage('baseUrlMsg', '');
    const access = requestLocalAccess(url);
    await trackBaseUrlChange(applyBaseUrl(url));
    // A typed URL that matches a preset switches to that provider; Custom stays editable until then.
    if (presetFor(url) !== 'custom') {
        $<HTMLSelectElement>('provider').value = presetFor(url);
        syncBaseUrlField($<HTMLInputElement>('baseUrl'), presetFor(url));
    }

    if (await access) {
        void refreshModels();
    } else if (cleanBaseUrl($<HTMLInputElement>('baseUrl').value) === url) {
        const settings = await getSettings();
        renderModels(null, settings.model);
        setMessage('modelMsg', 'Allow access to load the available models.');
    }

    return true;
}

/**
One row of a list on this page: its label and a button that removes the item.
*/
function listRow(label: HTMLElement, action: string, onClick: () => void, ariaLabel?: string): HTMLLIElement {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = action;
    if (ariaLabel !== undefined) {
        button.setAttribute('aria-label', ariaLabel);
    }

    button.addEventListener('click', onClick);
    li.append(label, button);
    return li;
}

function span(text: string, className?: string): HTMLSpanElement {
    const element = document.createElement('span');
    element.textContent = text;
    if (className !== undefined) {
        element.className = className;
    }

    return element;
}

async function renderOrigins(): Promise<void> {
    const settings = await getSettings();
    $('origins').replaceChildren(...settings.customOrigins.map(origin => listRow(span(origin), 'Remove', () => {
        void removeOrigin(origin);
    })));
}

async function removeOrigin(origin: string): Promise<void> {
    await updateSettings(s => ({customOrigins: s.customOrigins.filter(o => o !== origin)}));
    if (isBuiltinPattern(origin)) {
        return renderOrigins();
    } // Required host permission: never remove

    try {
        await chrome.permissions.remove({origins: [origin]});
    } catch {
    // Permission may already be gone
    }

    await renderOrigins();
}

async function addOrigin(): Promise<void> {
    const pattern = toMatchPattern($<HTMLInputElement>('originInput').value);
    if (pattern === null) {
        setMessage('originMsg', 'Enter a full http(s) URL such as https://pad.example.com (no wildcards).', 'error');
        return;
    }

    if (isBuiltinPattern(pattern)) {
        setMessage('originMsg', 'Already supported.', 'error');
        return;
    }

    const isGranted = await chrome.permissions.request({origins: [pattern]});
    if (!isGranted) {
        setMessage('originMsg', 'Permission was not granted; origin not added.', 'error');
        return;
    }

    await updateSettings(s => (s.customOrigins.includes(pattern) ? {} : {customOrigins: [...s.customOrigins, pattern]}));

    $<HTMLInputElement>('originInput').value = '';
    setMessage('originMsg', `Added ${pattern}.`, 'ok');
    await renderOrigins();
}

async function renderPacks(): Promise<void> {
    const packs = await getPacks();
    const rows = packs.map(pack => {
        const label = span(pack.title);
        if (pack.source !== undefined) {
            label.append(' ', span(pack.source, 'from'));
        }

        return listRow(label, 'Delete', () => {
            void removePack(pack.id).then(renderPacks);
        }, `Delete ${pack.title}`);
    });
    $('packs').replaceChildren(...rows);
}

/**
"Imported "A"." for one problem, "Imported 3 problems: "A", "B", "C"." for several.
*/
export function importedText(titles: string[]): string {
    const quoted = titles.map(t => `"${t}"`).join(', ');
    return titles.length === 1 ? `Imported ${quoted}.` : `Imported ${titles.length} problems: ${quoted}.`;
}

/**
Imports each chosen file with all its problems; a file with a problem that does not parse is listed with the parser's
message, and none of its problems are imported.
*/
async function importPacks(input: HTMLInputElement): Promise<void> {
    const messages = $('packMsgs');
    messages.textContent = '';
    for (const file of input.files ?? []) {
        // eslint-disable-next-line no-await-in-loop -- one at a time, so the stored list is read after the previous write
        const result = await addPacks(await file.text(), file.name);
        const li = document.createElement('li');
        const name = document.createElement('span');
        name.textContent = file.name;
        const message = document.createElement('span');
        message.className = 'error' in result ? 'msg error' : 'msg ok';
        message.textContent = 'error' in result ? result.error : importedText(result.map(p => p.title));
        li.append(name, message);
        messages.append(li);
    }

    input.value = '';
    await renderPacks();
}

async function testKey(): Promise<void> {
    await baseUrlSettled();
    const baseUrl = cleanBaseUrl($<HTMLInputElement>('baseUrl').value);
    if (baseUrl === null) {
        setMessage('testMsg', BAD_BASE_URL, 'error');
        return;
    }

    setMessage('testMsg', 'Testing...');
    const error = await checkKey({apiKey: $<HTMLInputElement>('apiKey').value.trim(), model: currentModel(), baseUrl});
    if (error) {
        setMessage('testMsg', failureText(error), 'error');
    } else {
        setMessage('testMsg', 'OK', 'ok');
    }
}

async function saveKeyFromForm(): Promise<void> {
    // The key belongs to the provider shown in the form; fall back to the stored one if the URL field is invalid.
    let url = cleanBaseUrl($<HTMLInputElement>('baseUrl').value);
    if (url === null) {
        const settings = await getSettings();
        url = settings.baseUrl;
    }

    await saveKeyFor(url, $<HTMLInputElement>('apiKey').value.trim());
}

async function init(): Promise<void> {
    const s = await getSettings();
    $<HTMLInputElement>('apiKey').value = activeApiKey(s);
    $<HTMLInputElement>('baseUrl').value = s.baseUrl;
    $<HTMLSelectElement>('provider').value = presetFor(s.baseUrl);
    syncBaseUrlField($<HTMLInputElement>('baseUrl'), presetFor(s.baseUrl));
    syncKeyFieldTo(s.baseUrl);
    $<HTMLSelectElement>('reasoningEffort').value = s.reasoningEffort;
    bindSettingCheckbox($<HTMLInputElement>('autoAnalyze'), 'autoAnalyze', s, saveSettings);
    bindSettingCheckbox($<HTMLInputElement>('highlightInEditor'), 'highlightInEditor', s, saveSettings);
    bindSettingCheckbox($<HTMLInputElement>('recordHistory'), 'recordHistory', s, saveSettings);
    bindScoreScale({min: $<HTMLInputElement>('scoreMin'), max: $<HTMLInputElement>('scoreMax'), message: $('scoreMsg')}, s, saveSettings);
    $('reasoningEffort').addEventListener('change', () => {
        const v = $<HTMLSelectElement>('reasoningEffort').value as ReasoningEffort;
        if (REASONING_EFFORTS.includes(v)) {
            void saveSettings({reasoningEffort: v});
        }
    });

    $('apiKey').addEventListener('blur', () => {
        void saveKeyFromForm().then(async () => refreshModels());
    });
    $('model').addEventListener('change', () => {
        const custom = $<HTMLInputElement>('modelCustom');
        custom.hidden = $<HTMLSelectElement>('model').value !== OTHER_MODEL;
        if (custom.hidden) {
            void saveSettings({model: currentModel()});
        } else {
            custom.focus();
        }
    });
    $('modelCustom').addEventListener('blur', () => {
        const model = currentModel();
        if (model !== '') {
            void saveSettings({model});
        }
    });
    $('refreshModels').addEventListener('click', () => {
        void refreshModels();
    });
    $('baseUrl').addEventListener('blur', () => {
        void saveBaseUrl();
    });
    $('provider').addEventListener('change', () => {
        const k = $<HTMLSelectElement>('provider').value;
        syncBaseUrlField($<HTMLInputElement>('baseUrl'), k);
        if (k === 'custom') {
            $('baseUrl').focus();
            return;
        }

        const p = PROVIDER_PRESETS[k as PresetKey];
        $<HTMLInputElement>('baseUrl').value = p.baseUrl;
        setMessage('baseUrlMsg', '');
        const access = requestLocalAccess(p.baseUrl);
        void trackBaseUrlChange(applyBaseUrl(p.baseUrl, p.model)).then(async () => {
            if (await access) {
                await refreshModels(p.model);
            } else if (cleanBaseUrl($<HTMLInputElement>('baseUrl').value) === p.baseUrl) {
                renderModels(null, p.model);
                setMessage('modelMsg', 'Allow access to load the available models.');
            }
        });
    });
    $('test').addEventListener('click', () => {
        void testKey();
    });
    $('addOrigin').addEventListener('click', () => {
        void addOrigin();
    });
    $('packFiles').addEventListener('change', () => {
        void importPacks($<HTMLInputElement>('packFiles'));
    });
    await renderOrigins();
    await renderPacks();
    await refreshModels(s.model);
}

// eslint-disable-next-line unicorn/no-optional-chaining-on-undeclared-variable -- the typeof check guards the bare `chrome` reference
if (typeof chrome !== 'undefined' && Boolean(chrome.storage?.local)) {
    void init();
}
