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
    ApiError,
    ConnectionError,
    send,
    serverEvents,
    type Transport,
} from './http.js';
import {
    NO_STRUCTURED_REVIEW,
    type ReviewError,
    buildReview,
    safeMessage,
} from './output.js';
import {buildUserParts, systemPrompt, type ReviewContext} from './prompt.js';
import {REVIEW_JSON_SCHEMA, parseReview} from './schema.js';

/*
The Claude API over plain fetch: one streamed POST /v1/messages per review, plus GET /v1/models for
the Options page. Anthropic's SDK did the same at about a megabyte per bundle.
*/

export const ANTHROPIC_VERSION = '2026-10-21';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
// Models with server-side refusal fallbacks (Claude Haiku 5.5 has none), per Anthropic's docs.
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-fable-5-2', 'claude-fable-5-1']);

export const REVIEW_OUTPUT_FORMAT = {type: 'json_schema', schema: REVIEW_JSON_SCHEMA} as const;

type Connection = {apiKey: string; baseUrl: string};
type Call = {method: 'GET' | 'POST'; body?: string; beta?: string};

/**
One Claude API request (with http.ts's retries). Only the origin of the base URL: one saved as
https://api.anthropic.com/v1 must not request /v1/v1/messages.
*/
async function request(connection: Connection, path: string, call: Call, transport: Transport): Promise<Response> {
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
    }, transport);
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
export async function readMessageStream(body: ReadableStream<Uint8Array> | null, onEvent?: (event: StreamEvent) => void): Promise<ClaudeMessage> {
    let message: ClaudeMessage | undefined;
    for await (const event of serverEvents<StreamEvent>(body)) {
        if (event.type === 'error') {
            throw new ApiError(event.error?.message ?? 'The stream failed.', undefined, {type: event.error?.type});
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

    throw new ApiError('The response ended before the message was complete.');
}

function mapClaudeError(error: unknown): ReviewError {
    const message = safeMessage(error);
    if (error instanceof ConnectionError) {
        return {kind: 'network', message};
    }

    if (!(error instanceof ApiError)) {
        return {kind: 'bad-output', message};
    }

    if (error.status === 401 || error.fields.type === 'authentication_error') {
        return {kind: 'auth', message};
    }

    if (error.status === 429 || error.fields.type === 'rate_limit_error') {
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

    const parsed = parseReview(replyText(message.content));
    return parsed ? buildReview(s, parsed, {servedBy: message.model, usage: mapUsage(message.usage), scale: options.scale}) : {kind: 'bad-output', message: NO_STRUCTURED_REVIEW};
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
