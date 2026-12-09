import {isLocal, originOf, trimTrailingSlashes} from '../settings.js';
import {noop} from '../shared/noop.js';
import type {ReviewError} from '../shared/types.js';
import {ApiError, send, type Transport} from './http.js';
import {type Connection, mapApiError} from './output.js';

/*
Lightweight provider discovery and shared request helpers (checkKey, listModels, isMissingKey).
Kept separate from review execution so the Options page never bundles prompt, schema, or SSE streaming code.
*/

export const ANTHROPIC_ORIGIN = 'https://api.anthropic.com';
export const ANTHROPIC_VERSION = '2026-10-21';

/**
A local server takes no key, but the Authorization header still needs a value.
*/
const LOCAL_KEY = 'local';

type ClaudeCall = {method: 'GET' | 'POST'; body?: string; beta?: string; signal?: AbortSignal};

/**
One Claude API request (with http.ts's retries). Only the origin of the base URL: one saved as
https://api.anthropic.com/v1 must not request /v1/v1/messages.
*/
export async function claudeRequest(connection: Connection, path: string, call: ClaudeCall, transport: Transport): Promise<Response> {
    return send({
        url: `${originOf(connection.baseUrl)}${path}`,
        method: call.method,
        body: call.body,
        headers: {
            'anthropic-version': ANTHROPIC_VERSION,
            // Required for a request from a browser context; the key is the user's own and goes only to Anthropic.
            'anthropic-dangerous-direct-browser-access': 'true',
            'x-api-key': connection.apiKey,
            ...(call.beta !== undefined && {'anthropic-beta': call.beta}),
        },
        signal: call.signal,
    }, transport);
}

/**
One OpenAI-compatible API request (with http.ts's retries).
*/
export async function openAiCall(
    c: Connection,
    path: string,
    transport: Transport,
    init: {body?: string; signal?: AbortSignal} = {},
): Promise<Response> {
    const base = trimTrailingSlashes(c.baseUrl);
    return send({
        url: `${base}${path}`,
        method: init.body === undefined ? 'GET' : 'POST',
        body: init.body,
        headers: {authorization: `Bearer ${c.apiKey.trim() === '' ? LOCAL_KEY : c.apiKey}`},
        signal: init.signal,
    }, transport);
}

/**
True when the base URL's provider needs a key and none is set.
*/
export const isMissingKey = (o: Connection): boolean => o.apiKey.trim() === '' && !isLocal(o.baseUrl);

const isAnthropic = (baseUrl: string): boolean => originOf(baseUrl) === ANTHROPIC_ORIGIN;

/**
Checks the key and the model id without generating anything. Returns null when OK.
*/
export async function checkKeyWithClaude(options: Connection & {model: string}, transport: Transport = {}): Promise<ReviewError | null> {
    try {
        const response = await claudeRequest(options, `/v1/models/${encodeURIComponent(options.model)}`, {method: 'GET'}, transport);
        await response.body?.cancel().catch(noop);
        return null;
    } catch (error) {
        return mapApiError(error);
    }
}

type ModelPage = {data?: Array<{id?: unknown}>; has_more?: boolean; last_id?: string | null};

/**
Every model id, a page of up to 1000 at a time; `pagesLeft` guards a server that never ends the list.
*/
async function collectClaudeModels(options: Connection, transport: Transport, ids: string[], cursor: {after?: string; pagesLeft: number}): Promise<void> {
    const {after, pagesLeft} = cursor;
    const query = `?limit=1000${after === undefined ? '' : `&after_id=${encodeURIComponent(after)}`}`;
    const response = await claudeRequest(options, `/v1/models${query}`, {method: 'GET'}, transport);
    const body = await response.json() as ModelPage;
    for (const m of body.data ?? []) {
        if (typeof m.id === 'string') {
            ids.push(m.id);
        }
    }

    const next = body.last_id ?? '';
    if (next !== '' && pagesLeft > 1 && body.has_more === true) {
        await collectClaudeModels(options, transport, ids, {after: next, pagesLeft: pagesLeft - 1});
    }
}

export async function listClaudeModels(options: Connection, transport: Transport = {}): Promise<ReviewError | {models: string[]}> {
    const ids: string[] = [];
    try {
        await collectClaudeModels(options, transport, ids, {pagesLeft: 20});
    } catch (error) {
        return mapApiError(error);
    }

    return {models: ids.sort((a, b) => a.localeCompare(b))};
}

type ListedModel = {id: string; type?: unknown};

/**
GET /models, accepting both list shapes: OpenAI's {object: 'list', data: [...]} and Together's bare array.
*/
async function fetchOpenAiModelList(c: Connection, transport: Transport): Promise<ListedModel[]> {
    const response = await openAiCall(c, '/models', transport);
    const body = await response.json() as unknown;
    const items: unknown = Array.isArray(body) ? body : (body as {data?: unknown} | null)?.data;
    return Array.isArray(items) ? items.filter((m): m is ListedModel => typeof (m as {id?: unknown} | null)?.id === 'string') : [];
}

/**
Checks the key and model name without generating anything. Returns null when OK. Some providers don't
implement GET /models/{id}, so a failed lookup falls back to listing models and looking for the id.
*/
export async function checkKeyWithOpenAi(options: Connection & {model: string}, transport: Transport = {}): Promise<ReviewError | null> {
    try {
        const response = await openAiCall(options, `/models/${encodeURIComponent(options.model)}`, transport);
        await response.body?.cancel().catch(noop);
        return null;
    } catch (error) {
        // Only fall back to listing models when the per-model endpoint is missing or unsupported;
        // auth, forbidden, rate-limit, server, and connection errors should surface directly.
        const isMissingEndpoint = error instanceof ApiError && [400, 404, 405, 501].includes(error.status ?? -1);
        if (!isMissingEndpoint) {
            return mapApiError(error);
        }
    }

    const wanted = options.model.toLowerCase();
    const similar: string[] = [];
    try {
        for (const m of await fetchOpenAiModelList(options, transport)) {
            if (m.id === options.model) {
                return null;
            }

            // Catch a missing org prefix ("DeepSeek-V4.1-Flash" vs "deepseek-ai/DeepSeek-V4.1-Flash") or wrong case.
            const id = m.id.toLowerCase();
            if (id === wanted || id.endsWith(`/${wanted}`)) {
                similar.push(m.id);
            }
        }
    } catch (error) {
        return mapApiError(error);
    }

    const hint = similar.length > 0 ? ` Did you mean ${similar.slice(0, 3).map(id => `"${id}"`).join(' or ')}?` : '';
    return {kind: 'bad-model', message: `Model "${options.model}" isn't offered by this provider.${hint}`};
}

// Providers that label model types (Together) are filtered by type; others (OpenAI) by id.
const TEXT_TYPES = new Set(['chat', 'language', 'code']);
const NON_TEXT_ID = /embed|whisper|tts|dall-e|image|moderation|realtime|transcribe|audio|rerank|sora/iu;

/**
The provider's text-generation models (sorted, de-duplicated) for the Options page dropdown.
*/
export async function listOpenAiModels(options: Connection, transport: Transport = {}): Promise<ReviewError | {models: string[]}> {
    const ids = new Set<string>();
    try {
        for (const m of await fetchOpenAiModelList(options, transport)) {
            const isText = typeof m.type === 'string' ? TEXT_TYPES.has(m.type) : !NON_TEXT_ID.test(m.id);
            if (isText) {
                ids.add(m.id);
            }
        }
    } catch (error) {
        return mapApiError(error);
    }

    return {models: [...ids].sort((a, b) => a.localeCompare(b))};
}

/**
Checks the key and the model id without generating anything. Returns null when OK.
*/
export async function checkKey(options: Connection & {model: string}, transport?: Transport): Promise<ReviewError | null> {
    if (isMissingKey(options)) {
        return {kind: 'no-key', message: 'No API key set.'};
    }

    return isAnthropic(options.baseUrl) ? checkKeyWithClaude(options, transport) : checkKeyWithOpenAi(options, transport);
}

/**
The provider's text-generation models, sorted, for the Options page dropdown.
*/
export async function listModels(options: Connection, transport?: Transport): Promise<ReviewError | {models: string[]}> {
    if (isMissingKey(options)) {
        return {kind: 'no-key', message: 'No API key set.'};
    }

    return isAnthropic(options.baseUrl) ? listClaudeModels(options, transport) : listOpenAiModels(options, transport);
}
