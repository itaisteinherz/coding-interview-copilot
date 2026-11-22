import {z} from 'zod';
import {type ReasoningEffort, originOf} from '../settings.js';
import type {
    Phase,
    Review,
    Snapshot,
    Usage,
} from '../shared/types.js';
import type {ScoreScale} from '../shared/score.js';
import {noop} from '../shared/noop.js';
import {
    NO_STRUCTURED_REVIEW,
    type ReviewError,
    buildReview,
    safeMessage,
} from './output.js';
import {buildUserParts, systemPrompt, type ReviewContext} from './prompt.js';
import {reviewSchema} from './schema.js';

/*
The Claude API over plain fetch: one streamed POST /v1/messages per review, plus GET /v1/models for
the Options page. Anthropic's SDK did the same at about a megabyte per bundle.
*/

export const ANTHROPIC_VERSION = '2026-10-21';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
// Models with server-side refusal fallbacks (Claude Haiku 5.5 has none), per Anthropic's docs.
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-fable-5-2', 'claude-fable-5-1']);

/**
Strict structured output: zod's JSON schema without the `$schema` tag and the safe-integer bounds it
adds to every int (structured outputs reject `minimum`/`maximum`). Objects already come out closed
(`additionalProperties: false`) with every field required.
*/
function strict(node: unknown): unknown {
    if (Array.isArray(node)) {
        return node.map(n => strict(n));
    }

    if (node === null || typeof node !== 'object') {
        return node;
    }

    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
        const isSafeIntBound = (key === 'minimum' || key === 'maximum') && Math.abs(value as number) === Number.MAX_SAFE_INTEGER;
        if (key !== '$schema' && !isSafeIntBound) {
            out[key] = strict(value);
        }
    }

    return out;
}

export const REVIEW_OUTPUT_FORMAT = {type: 'json_schema', schema: strict(z.toJSONSchema(reviewSchema))} as const;

/**
A failed request: `status` is the HTTP status (absent for a failure inside the stream), `type` the
API's error type (`rate_limit_error`, `overloaded_error`, ...).
*/
export class ClaudeApiError extends Error {
    constructor(message: string, readonly status?: number, readonly type?: string) {
        super(message);
        this.name = 'ClaudeApiError';
    }
}

/**
The connection itself failed (offline, DNS, CORS), so no HTTP status exists.
*/
export class ClaudeConnectionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ClaudeConnectionError';
    }
}

type Transport = {
    fetch?: typeof fetch;
    /**
    Waits before a retry; replaced in tests.
    */
    sleep?: (ms: number) => Promise<void>;
};

type Connection = {apiKey: string; baseUrl: string};

const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504, 529]);
const MAX_RETRIES = 2;
// Longer waits than this are reported instead: the interviewer is watching the panel.
const MAX_RETRY_WAIT_MS = 10_000;

const defaultSleep = async (ms: number) => new Promise<void>(resolve => {
    setTimeout(resolve, ms);
});

function headerNumber(headers: Headers | undefined, name: string): number | undefined {
    const value = headers?.get(name);
    const n = value === null || value === undefined || value.trim() === '' ? NaN : Number(value);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
The wait the server asked for (retry-after-ms, then retry-after in seconds), else exponential backoff
from 0.5 s with up to 25% jitter. Undefined when the server asks for more than MAX_RETRY_WAIT_MS.
*/
export function retryDelay(headers: Headers | undefined, attempt: number): number | undefined {
    const seconds = headerNumber(headers, 'retry-after');
    const asked = headerNumber(headers, 'retry-after-ms') ?? (seconds === undefined ? undefined : seconds * 1000);
    if (asked !== undefined) {
        return asked <= MAX_RETRY_WAIT_MS ? asked : undefined;
    }

    return Math.min(500 * (2 ** attempt), 8000) * (1 - (Math.random() * 0.25));
}

/**
The API's error message from a JSON error body ({type: 'error', error: {type, message}}), else the raw
text; safeMessage later hides an HTML page.
*/
async function errorFrom(response: Response): Promise<ClaudeApiError> {
    const text = await response.text().catch(() => '');
    let type: string | undefined;
    let detail = text === '' ? response.statusText : text;
    try {
        const body = JSON.parse(text) as {error?: {type?: unknown; message?: unknown}};
        if (typeof body.error?.message === 'string') {
            detail = body.error.message;
            type = typeof body.error.type === 'string' ? body.error.type : undefined;
        }
    } catch {}

    return new ClaudeApiError(`${response.status} ${detail}`.trim(), response.status, type);
}

type RequestInit = {method: 'GET' | 'POST'; body?: string; beta?: string};
type Call = {connection: Connection; path: string; init: RequestInit; transport: Transport};

/**
One try: the OK response, or how long to wait before the next try. Throws when no retry is left or allowed.
*/
async function attemptRequest({connection, path, init, transport}: Call, attempt: number): Promise<Response | {wait: number}> {
    const headers: Record<string, string> = {
        accept: init.body === undefined ? 'application/json' : 'text/event-stream',
        'anthropic-version': ANTHROPIC_VERSION,
        // Required for a request from a browser context; the key is the user's own and goes only to Anthropic.
        'anthropic-dangerous-direct-browser-access': 'true',
        'x-api-key': connection.apiKey,
        ...(init.body !== undefined && {'content-type': 'application/json'}),
        ...(init.beta !== undefined && {'anthropic-beta': init.beta}),
    };
    let response: Response;
    try {
        // Only the origin: a base URL saved as https://api.anthropic.com/v1 must not request /v1/v1/messages.
        // `credentials: 'omit'` keeps the user's claude.ai cookies off API requests.
        response = await (transport.fetch ?? fetch)(`${originOf(connection.baseUrl)}${path}`, {
            method: init.method, headers, body: init.body, credentials: 'omit',
        });
    } catch (error) {
        if (attempt >= MAX_RETRIES) {
            throw new ClaudeConnectionError(error instanceof Error ? `Connection error: ${error.message}` : 'Connection error.');
        }

        return {wait: retryDelay(undefined, attempt) ?? 0};
    }

    if (response.ok) {
        return response;
    }

    const should = response.headers.get('x-should-retry');
    const isRetryable = should === null ? RETRYABLE.has(response.status) : should === 'true';
    const wait = isRetryable && attempt < MAX_RETRIES ? retryDelay(response.headers, attempt) : undefined;
    if (wait === undefined) {
        throw await errorFrom(response);
    }

    await response.body?.cancel().catch(noop);
    return {wait};
}

/**
One API request with up to MAX_RETRIES retries on rate limits, overload, server errors and dropped
connections (the SDK's policy; the server's `x-should-retry` header overrides it). Resolves to an OK
response, so a stream that fails midway is not retried.
*/
async function request(connection: Connection, path: string, init: RequestInit, transport: Transport): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
        // eslint-disable-next-line no-await-in-loop -- retries are sequential by definition
        const result = await attemptRequest({
            connection, path, init, transport,
        }, attempt);
        if (result instanceof Response) {
            return result;
        }

        // eslint-disable-next-line no-await-in-loop -- the wait between two tries
        await (transport.sleep ?? defaultSleep)(result.wait);
    }
}

type Block = {type: string; text?: string; thinking?: string; to?: {model?: string}};
type ClaudeUsage = {
    input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null;
};
export type ClaudeMessage = {
    model: string;
    content: Block[];
    stop_reason: string | null;
    stop_details?: {explanation?: string} | null;
    usage: ClaudeUsage;
};

/**
The stream events this client reads; others (ping, content_block_stop, signature deltas) pass through unread.
*/
type StreamEvent =
    | {type: 'message_start'; message: ClaudeMessage}
    | {type: 'content_block_start'; index: number; content_block: Block}
    | {type: 'content_block_delta'; index: number; delta: {type: string; text?: string; thinking?: string}}
    | {type: 'message_delta'; delta: {stop_reason?: string | null; stop_details?: ClaudeMessage['stop_details']}; usage?: Record<string, unknown>}
    | {type: 'message_stop'}
    | {type: 'error'; error?: {type?: string; message?: string}}
    | {type: 'ping' | 'content_block_stop'};

function parseEvent(chunk: string): StreamEvent | undefined {
    const data = chunk.split(/\r?\n/u).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /u, '')).join('\n');
    return data === '' ? undefined : JSON.parse(data) as StreamEvent;
}

/**
Server-sent events from a response body, one parsed `data:` payload per event.

@yields Each event, in order.
*/
async function * serverEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
    const decoder = new TextDecoder();
    let buffer = '';
    const drain = function * (isFinal: boolean) {
        const parts = buffer.split(/\r?\n\r?\n/u);
        buffer = isFinal ? '' : parts.pop() ?? '';
        for (const part of parts) {
            const event = parseEvent(part);
            if (event) {
                yield event;
            }
        }
    };

    for await (const bytes of body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(bytes, {stream: true});
        yield * drain(false);
    }

    buffer += decoder.decode();
    yield * drain(true);
}

type Delta = Extract<StreamEvent, {type: 'content_block_delta'}>['delta'];

function appendDelta(block: Block | undefined, delta: Delta): void {
    if (block === undefined) {
        return;
    }

    if (delta.type === 'text_delta') {
        block.text = (block.text ?? '') + (delta.text ?? '');
    } else if (delta.type === 'thinking_delta') {
        block.thinking = (block.thinking ?? '') + (delta.thinking ?? '');
    }
}

/**
Overwrites the counts a message_delta carries: they are whole-message totals, and absent ones stay.
*/
function mergeUsage(usage: ClaudeUsage, update: Record<string, unknown> | undefined): void {
    for (const [key, value] of Object.entries(update ?? {})) {
        if (value !== null && value !== undefined) {
            (usage as Record<string, unknown>)[key] = value;
        }
    }
}

/**
Applies one event to the message being built, as the SDK's finalMessage() did. A fallback block names
the model that served the rest of the reply; message_delta usage counts are whole-message totals.
*/
function apply(message: ClaudeMessage, event: StreamEvent): void {
    switch (event.type) {
        case 'content_block_start': {
            message.content[event.index] = {...event.content_block};
            const fallbackModel = event.content_block.type === 'fallback' ? event.content_block.to?.model : undefined;
            if (fallbackModel !== undefined) {
                message.model = fallbackModel;
            }

            return;
        }

        case 'content_block_delta': {
            appendDelta(message.content.at(event.index), event.delta);
            return;
        }

        case 'message_delta': {
            message.stop_reason = event.delta.stop_reason ?? message.stop_reason;
            message.stop_details = event.delta.stop_details ?? message.stop_details;
            mergeUsage(message.usage, event.usage);
            break;
        }

        // Handled by readMessageStream, or nothing to record.
        case 'message_start':
        case 'message_stop':
        case 'content_block_stop':
        case 'error':
        case 'ping':
    }
}

/**
The final message from a streamed reply; throws on an error event or a stream that ends early.
*/
export async function readMessageStream(body: ReadableStream<Uint8Array>, onEvent?: (event: StreamEvent) => void): Promise<ClaudeMessage> {
    let message: ClaudeMessage | undefined;
    for await (const event of serverEvents(body)) {
        if (event.type === 'error') {
            throw new ClaudeApiError(event.error?.message ?? 'The stream failed.', undefined, event.error?.type);
        }

        onEvent?.(event);
        if (event.type === 'message_start') {
            message = {...event.message, content: []};
        } else if (message && event.type === 'message_stop') {
            return message;
        } else if (message) {
            apply(message, event);
        }
    }

    throw new ClaudeApiError('The response ended before the message was complete.');
}

function mapClaudeError(error: unknown): ReviewError {
    const message = safeMessage(error);
    if (error instanceof ClaudeConnectionError) {
        return {kind: 'network', message};
    }

    if (!(error instanceof ClaudeApiError)) {
        return {kind: 'bad-output', message};
    }

    if (error.status === 401 || error.type === 'authentication_error') {
        return {kind: 'auth', message};
    }

    if (error.status === 429 || error.type === 'rate_limit_error') {
        return {kind: 'rate-limit', message};
    }

    // eslint-disable-next-line unicorn/prefer-ternary -- one `if` per error class reads clearer than a nested ternary
    if (error.status === 404) {
        return {kind: 'bad-model', message: `${message} Check the base URL and the exact model id.`};
    }

    // As in the OpenAI client: any other API failure is reported as "network" with its message.
    return {kind: 'network', message};
}

function phaseOf(event: StreamEvent): Phase | undefined {
    if (event.type === 'message_start') {
        return 'started';
    }

    if (event.type === 'content_block_start' && event.content_block.type === 'thinking') {
        return 'thinking';
    }

    return event.type === 'content_block_delta' && event.delta.type === 'text_delta' ? 'writing' : undefined;
}

function mapUsage(u: ClaudeUsage): Usage {
    const cached = u.cache_read_input_tokens ?? 0;
    return {
        input: (u.input_tokens ?? 0) + cached + (u.cache_creation_input_tokens ?? 0),
        cached,
        output: u.output_tokens ?? 0,
        reasoning: 0,
    };
}

/**
The reply text. After a server-side fallback, only the text after the last fallback block is the
fallback model's answer; text before it is the declined model's partial output.
*/
function replyText(content: Block[]): string {
    const afterFallback = content.map(b => b.type).lastIndexOf('fallback') + 1;
    return content.slice(afterFallback).map(b => (b.type === 'text' ? b.text ?? '' : '')).join('');
}

function userContent(s: Snapshot, ctx: ReviewContext) {
    const {pad, review} = buildUserParts(s, ctx);
    return [
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Claude API field name
        {type: 'text', text: `${pad}\n`, cache_control: {type: 'ephemeral'}},
        {type: 'text', text: review},
    ];
}

export function reviewRequestBody(s: Snapshot, ctx: ReviewContext, options: {model: string; reasoningEffort: ReasoningEffort; scale: ScoreScale}) {
    /* eslint-disable @typescript-eslint/naming-convention -- Claude API field names */
    return {
        model: options.model,
        // Two cache markers: after the system prompt (the same for every review on a score range) and after the
        // pad's part of the message (problem, pack, language). Later reviews read both from the cache. Never one
        // on the whole request (top-level cache_control): that caches up to the code, which changes every
        // review, so each review paid for a cache write and never read it back.
        system: [{type: 'text', text: systemPrompt(options.scale), cache_control: {type: 'ephemeral'}}],
        messages: [{role: 'user', content: userContent(s, ctx)}],
        max_tokens: 16_000,
        stream: true,
        output_config: {effort: options.reasoningEffort, format: REVIEW_OUTPUT_FORMAT},
        ...(FALLBACK_MODELS.has(options.model) && {fallbacks: 'default'}),
    };
    /* eslint-enable @typescript-eslint/naming-convention */
}

export async function reviewWithClaude(
    s: Snapshot,
    ctx: ReviewContext,
    options: Connection & {
        model: string; reasoningEffort: ReasoningEffort; scale: ScoreScale; onPhase?: (p: Phase) => void;
    },
    transport: Transport = {},
): Promise<Review | ReviewError> {
    let message;
    try {
        // Streaming keeps bytes flowing, so Chrome does not kill the MV3 worker during a long think.
        options.onPhase?.('sending');
        const response = await request(options, '/v1/messages', {
            method: 'POST',
            body: JSON.stringify(reviewRequestBody(s, ctx, options)),
            beta: FALLBACK_MODELS.has(options.model) ? FALLBACK_BETA : undefined,
        }, transport);
        if (!response.body) {
            throw new ClaudeApiError('The response had no body.');
        }

        message = await readMessageStream(response.body, event => {
            const phase = phaseOf(event);
            if (phase !== undefined) {
                options.onPhase?.(phase);
            }
        });
        options.onPhase?.('checking');
    } catch (error) {
        return mapClaudeError(error);
    }

    if (message.stop_reason === 'refusal') {
        return {kind: 'refusal', message: message.stop_details?.explanation ?? 'The model declined to review this code.'};
    }

    if (message.stop_reason === 'max_tokens' || message.stop_reason === 'model_context_window_exceeded') {
        return {kind: 'incomplete', message: `The model's response was cut off (${message.stop_reason}).`};
    }

    let parsed;
    try {
        parsed = reviewSchema.safeParse(JSON.parse(replyText(message.content)));
    } catch {
        parsed = undefined;
    }

    return parsed?.success ? buildReview(s, parsed.data, {servedBy: message.model, usage: mapUsage(message.usage), scale: options.scale}) : {kind: 'bad-output', message: NO_STRUCTURED_REVIEW};
}

/**
Checks the key and the model id without generating anything. Returns null when OK.
*/
export async function checkKeyWithClaude(options: Connection & {model: string}, transport: Transport = {}): Promise<ReviewError | null> {
    try {
        const response = await request(options, `/v1/models/${encodeURIComponent(options.model)}`, {method: 'GET'}, transport);
        await response.body?.cancel().catch(noop);
        return null;
    } catch (error) {
        return mapClaudeError(error);
    }
}

type ModelPage = {data?: Array<{id?: unknown}>; has_more?: boolean; last_id?: string | null};

/**
Every model id, a page of up to 1000 at a time; `pagesLeft` guards a server that never ends the list.
*/
async function collectModels(options: Connection, transport: Transport, ids: string[], cursor: {after?: string; pagesLeft: number}): Promise<void> {
    const {after, pagesLeft} = cursor;
    const query = `?limit=1000${after === undefined ? '' : `&after_id=${encodeURIComponent(after)}`}`;
    const response = await request(options, `/v1/models${query}`, {method: 'GET'}, transport);
    const body = await response.json() as ModelPage;
    for (const m of body.data ?? []) {
        if (typeof m.id === 'string') {
            ids.push(m.id);
        }
    }

    const next = body.last_id ?? '';
    if (next !== '' && pagesLeft > 1 && body.has_more === true) {
        await collectModels(options, transport, ids, {after: next, pagesLeft: pagesLeft - 1});
    }
}

export async function listClaudeModels(options: Connection, transport: Transport = {}): Promise<ReviewError | {models: string[]}> {
    const ids: string[] = [];
    try {
        await collectModels(options, transport, ids, {pagesLeft: 20});
    } catch (error) {
        return mapClaudeError(error);
    }

    return {models: ids.sort((a, b) => a.localeCompare(b))};
}
