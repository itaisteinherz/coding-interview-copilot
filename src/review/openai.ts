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
    sleep,
    type Transport,
} from './http.js';
import {
    type Connection,
    type ReviewError,
    type ReviewOptions,
    buildReview,
    cutOffError,
    mapApiError,
    refusalError,
} from './output.js';
import {
    buildUserMessage,
    buildUserParts,
    systemPrompt,
    type ReviewContext,
} from './prompt.js';
import {REVIEW_FORMAT, parseReview} from './schema.js';

/*
The OpenAI Responses API over plain fetch, as OpenAI, Together and local servers (Ollama, LM Studio)
serve it: one streamed POST /responses per review, plus GET /models for the Options page.
*/

/**
What an OpenAI-compatible provider takes beyond the common request (the provider table in client.ts sets it).
*/
export type OpenAiCaps = {
    /**
    Sends `prompt_cache_key`; other providers may reject unknown fields.
    */
    cacheKey: boolean;
    /**
    The model caches a prompt only up to a marked breakpoint, and never caches top-level `instructions`.
    */
    breakpoints(model: string): boolean;
    /**
    Retries a bare 404 once: Together intermittently answers a valid model with one.
    */
    retryNotFound: boolean;
};

export const NO_CAPS: OpenAiCaps = {cacheKey: false, breakpoints: () => false, retryNotFound: false};

/**
A local server takes no key, but the Authorization header still needs a value.
*/
const LOCAL_KEY = 'local';

async function call(
    c: Connection,
    path: string,
    transport: Transport,
    init: {body?: string; signal?: AbortSignal} = {},
): Promise<Response> {
    // eslint-disable-next-line regexp/no-super-linear-move -- single base URL string
    const base = c.baseUrl.trim().replace(/\/+$/u, '');
    return send({
        url: `${base}${path}`,
        method: init.body === undefined ? 'GET' : 'POST',
        body: init.body,
        headers: {authorization: `Bearer ${c.apiKey.trim() === '' ? LOCAL_KEY : c.apiKey}`},
        signal: init.signal,
    }, transport);
}

type OutputItem = {type: string; content?: Array<{type: string; text?: string; refusal?: string}>};
type ResponseBody = {
    status?: string;
    model?: string;
    output?: OutputItem[];
    incomplete_details?: {reason?: string} | null;
    error?: {message?: string; code?: string} | null;
    usage?: unknown;
};
type StreamEvent = {
    type?: string;
    error?: {message?: string; code?: string};
    item?: {type?: string};
    response?: ResponseBody;
    message?: string;
    code?: string;
};

const TERMINAL = new Set(['response.completed', 'response.incomplete', 'response.failed']);

function phaseOf(event: StreamEvent & {type: string}): Phase | undefined {
    if (event.type === 'response.created' || event.type === 'response.in_progress') {
        return 'started';
    }

    if (event.type.startsWith('response.reasoning') || (event.type === 'response.output_item.added' && event.item?.type === 'reasoning')) {
        return 'thinking';
    }

    return event.type === 'response.output_text.delta' ? 'writing' : undefined;
}

/**
The final response from a streamed reply (the payload of its last event); throws on an error event, a
failed response, or a stream that ends early.
*/
async function readResponse(body: ReadableStream<Uint8Array> | null, onPhase?: (p: Phase) => void): Promise<ResponseBody> {
    for await (const event of serverEvents<StreamEvent | null>(body)) {
        if (typeof event !== 'object' || event === null) {
            continue;
        }

        // An error event, or a bare {error: {...}} payload as some compatible servers send mid-stream.
        if (event.type === 'error' || (typeof event.type !== 'string' && event.error)) {
            const message = event.message ?? event.error?.message ?? 'The stream failed.';
            throw new ApiError(message, undefined, {code: event.code ?? event.error?.code});
        }

        const {type} = event;
        if (typeof type !== 'string') {
            continue;
        }

        const phase = phaseOf({...event, type});
        if (phase !== undefined) {
            onPhase?.(phase);
        }

        if (TERMINAL.has(type) && event.response) {
            if (type === 'response.failed') {
                const {error} = event.response;
                throw new ApiError(error?.message ?? 'The response failed.', undefined, {code: error?.code});
            }

            return event.response; // Leaving the loop cancels the rest of the stream
        }
    }

    throw new ApiError('The response ended before the reply was complete.');
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function mapUsage(u: unknown): Usage | undefined {
    if (typeof u !== 'object' || u === null) {
        return undefined;
    }

    const x = u as {
        input_tokens?: unknown; output_tokens?: unknown; input_tokens_details?: {cached_tokens?: unknown} | null; output_tokens_details?: {reasoning_tokens?: unknown} | null;
    };
    return {
        input: count(x.input_tokens),
        cached: count(x.input_tokens_details?.cached_tokens),
        output: count(x.output_tokens),
        reasoning: count(x.output_tokens_details?.reasoning_tokens),
    };
}

/**
Models that rejected the cache fields in this worker's life: their later reviews go without them at once.
*/
const rejectsBreakpoints = new Set<string>();
const modelKey = (o: {baseUrl: string; model: string}) => `${originOf(o.baseUrl)} ${o.model}`;

/**
The prompt fields of a Responses request. With breakpoints, the instructions move into a developer message and one
explicit breakpoint ends the part of the prompt that is the same for every review of a pad, so later reviews read
it from the cache. Otherwise: top-level instructions and one input string, as every OpenAI-compatible provider takes.
*/
function promptFields(s: Snapshot, ctx: ReviewContext, scale: ScoreScale, hasBreakpoints: boolean) {
    if (!hasBreakpoints) {
        return {instructions: systemPrompt(scale), input: buildUserMessage(s, ctx)};
    }

    const {pad, review} = buildUserParts(s, ctx);
    /* eslint-disable @typescript-eslint/naming-convention -- OpenAI Responses API field names */
    return {
        prompt_cache_options: {mode: 'explicit'},
        input: [
            {role: 'developer', content: [{type: 'input_text', text: systemPrompt(scale)}]},
            {
                role: 'user',
                content: [
                    {type: 'input_text', text: `${pad}\n`, prompt_cache_breakpoint: {mode: 'explicit'}},
                    {type: 'input_text', text: review},
                ],
            },
        ],
    };
    /* eslint-enable @typescript-eslint/naming-convention */
}

/**
A 400 naming one of the prompt-cache fields: the model does not take them after all.
*/
const isCacheFieldRejected = (error: unknown): boolean => error instanceof ApiError && error.status === 400
    && `${error.fields.param ?? ''} ${error.message}`.includes('prompt_cache');

const NOT_FOUND_RETRY_MS = 500;

/**
 Together intermittently answers a valid model with a bare "404 Not Found (POST /v1/responses)"
 (about 1 call in 8); a moment later the same call works. Its answers for a really unknown model are
 its HTML 404 page or a JSON model-not-found error, which are not retried.
 */
const isTransientNotFound = (error: unknown): boolean => error instanceof ApiError && error.status === 404
    && error.fields.code !== 'model_not_found' && !/<html|model/iu.test(error.message);

function reviewBody(s: Snapshot, ctx: ReviewContext, options: ReviewOptions, caps: OpenAiCaps, hasBreakpoints: boolean): string {
    const cacheKey = caps.cacheKey && options.cacheKey !== undefined && options.cacheKey !== '' ? options.cacheKey : undefined;
    /* eslint-disable @typescript-eslint/naming-convention -- OpenAI Responses API field names */
    return JSON.stringify({
        model: options.model,
        ...promptFields(s, ctx, options.scale, hasBreakpoints),
        text: {format: REVIEW_FORMAT},
        reasoning: {effort: options.reasoningEffort},
        // Valid reviews use under 1k tokens; the cap bounds a runaway (it then ends as 'incomplete').
        max_output_tokens: 4000,
        store: false,
        // Streaming keeps bytes flowing: Chrome kills an MV3 worker whose fetch gets no response for 30 s,
        // and a reasoning model can think that long before the first byte of a non-streamed reply.
        stream: true,
        ...(cacheKey !== undefined && {prompt_cache_key: cacheKey}),
    });
    /* eslint-enable @typescript-eslint/naming-convention */
}

function reviewOf(s: Snapshot, response: ResponseBody, scale: ScoreScale): Review | ReviewError {
    const messages = (response.output ?? []).filter(item => item.type === 'message');
    const refusal = messages.flatMap(item => item.content ?? []).find(part => part.type === 'refusal');
    if (refusal) {
        return refusalError(refusal.refusal);
    }

    if (response.status === 'incomplete') {
        return cutOffError(response.incomplete_details?.reason ?? 'unknown');
    }

    // The last message whose text is a review: a provider may send a preamble message before it.
    const textOf = (item: OutputItem) => (item.content ?? []).filter(part => part.type === 'output_text').map(part => part.text ?? '').join('');
    let parsed: ReturnType<typeof parseReview>;
    for (const item of messages) {
        parsed = parseReview(textOf(item)) ?? parsed;
    }

    return buildReview(s, parsed, {servedBy: response.model ?? '', usage: mapUsage(response.usage), scale});
}

export async function reviewWithOpenAi(
    s: Snapshot,
    ctx: ReviewContext,
    options: ReviewOptions,
    caps: OpenAiCaps,
    transport: Transport = {},
): Promise<Review | ReviewError> {
    const hasBreakpoints = caps.breakpoints(options.model);
    const attempt = async (isCached = hasBreakpoints && !rejectsBreakpoints.has(modelKey(options))) => {
        const response = await call(options, '/responses', transport, {body: reviewBody(s, ctx, options, caps, isCached), signal: options.signal});
        return readResponse(response.body, options.onPhase);
    };

    let response;
    try {
        options.onPhase?.('sending');
        response = await attempt().catch(async (error: unknown) => {
            if (options.signal?.aborted) {
                throw error;
            }

            // A model that turned out not to take cache breakpoints: once more without them.
            if (hasBreakpoints && isCacheFieldRejected(error)) {
                rejectsBreakpoints.add(modelKey(options));
                return attempt(false);
            }

            if (!caps.retryNotFound || !isTransientNotFound(error)) {
                throw error;
            }

            await (transport.sleep ? transport.sleep(NOT_FOUND_RETRY_MS) : sleep(NOT_FOUND_RETRY_MS, options.signal));
            if (options.signal?.aborted) {
                throw error;
            }

            return attempt();
        });
        options.onPhase?.('checking');
    } catch (error) {
        return mapApiError(error);
    }

    return reviewOf(s, response, options.scale);
}

type ListedModel = {id: string; type?: unknown};

/**
 GET /models, accepting both list shapes: OpenAI's {object: 'list', data: [...]} and Together's bare array.
 */
async function fetchModelList(c: Connection, transport: Transport): Promise<ListedModel[]> {
    const response = await call(c, '/models', transport);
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
        const response = await call(options, `/models/${encodeURIComponent(options.model)}`, transport);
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
        for (const m of await fetchModelList(options, transport)) {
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
        for (const m of await fetchModelList(options, transport)) {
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
