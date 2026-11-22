import {toMatchPattern} from '../background/origins.js';
import {isLocal} from '../settings.js';
import {providerFor} from '../review/client.js';

/**
The base URL is set by the provider preset; only "Custom" lets the user type one.
*/
export function syncBaseUrlField(input: HTMLInputElement, provider: string): void {
    input.readOnly = provider !== 'custom';
    input.title = input.readOnly ? 'Set by the provider. Choose "Custom" to enter another URL.' : '';
}

export const LOCAL_NOTE = 'Runs on this computer: the candidate\'s code never leaves it. Start the app and load a model first.';

/**
A local provider takes no API key: the key field is hidden, a note says why, and the test button checks only the model.
*/
export function syncKeyField(
    fields: {label: HTMLElement; input: HTMLInputElement; test: HTMLButtonElement; note: HTMLElement},
    baseUrl: string,
): void {
    const isLocalProvider = !providerFor(baseUrl).needsKey;
    fields.label.hidden = isLocalProvider;
    fields.input.hidden = isLocalProvider;
    fields.note.hidden = !isLocalProvider;
    fields.note.textContent = isLocalProvider ? LOCAL_NOTE : '';
    fields.test.textContent = isLocalProvider ? 'Test model' : 'Test key';
}

/**
The host permission a local base URL needs (local servers are not in the manifest), or null.
*/
export function localPermissionPattern(baseUrl: string): string | null {
    return isLocal(baseUrl) ? toMatchPattern(baseUrl) : null;
}
