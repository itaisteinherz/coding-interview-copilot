import {originOf} from '../settings.js';
import type {
    Phase,
    Review,
    ReviewError,
    Snapshot,
    Usage,
} from '../shared/types.js';
import type {ScoreScale} from '../shared/score.js';
import {
    ApiError,
    serverEvents,
    wait,
    type Transport,
} from './http.js';
import {openAiCall} from './models.js';
import {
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
serve it: one streamed POST /responses per review.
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
An error event, or a bare `{error: {...}}` payload as some compatible servers send mid-stream.
*/
function streamError(event: StreamEvent): ApiError | undefined {
    if (event.type === 'error' || (typeof event.type !== 'string' && event.error)) {
        const message = event.message ?? event.error?.message ?? 'The stream failed.';
        return new ApiError(message, undefined, {code: event.code ?? event.error?.code});
    }

    return undefined;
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

        const error = streamError(event);
        if (error) {
            throw error;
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
                const {error: responseError} = event.response;
                throw new ApiError(responseError?.message ?? 'The response failed.', undefined, {code: responseError?.code});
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

function reviewBody(
    s: Snapshot,
    ctx: ReviewContext,
    options: ReviewOptions,
    cache: {caps: OpenAiCaps; hasBreakpoints: boolean},
): string {
    const cacheKey = cache.caps.cacheKey && options.cacheKey !== undefined && options.cacheKey !== '' ? options.cacheKey : undefined;
    /* eslint-disable @typescript-eslint/naming-convention -- OpenAI Responses API field names */
    return JSON.stringify({
        model: options.model,
        ...promptFields(s, ctx, options.scale, cache.hasBreakpoints),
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
    {caps, transport = {}}: {caps: OpenAiCaps; transport?: Transport},
): Promise<Review | ReviewError> {
    const hasBreakpoints = caps.breakpoints(options.model);
    const attempt = async (isCached = hasBreakpoints && !rejectsBreakpoints.has(modelKey(options))) => {
        const response = await openAiCall(options, '/responses', transport, {
            body: reviewBody(s, ctx, options, {caps, hasBreakpoints: isCached}),
            signal: options.signal,
        });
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

            await wait(NOT_FOUND_RETRY_MS, transport, options.signal);
            return attempt();
        });
        options.onPhase?.('checking');
    } catch (error) {
        return mapApiError(error);
    }

    return reviewOf(s, response, options.scale);
}
