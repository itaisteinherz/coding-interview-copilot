import OpenAI from 'openai';
import {
    type ReasoningEffort,
    isAnthropic,
    isLocal,
    isMissingKey,
    originOf,
} from '../settings.js';
import type {
    Phase,
    Review,
    Snapshot,
    Usage,
} from '../shared/types.js';
import type {ScoreScale} from '../shared/score.js';
import {checkKeyWithClaude, listClaudeModels, reviewWithClaude} from './anthropic.js';
import {
    MAX_CODE_CHARS,
    NO_STRUCTURED_REVIEW,
    type ReviewError,
    buildReview,
    safeMessage,
} from './output.js';
import {
    buildUserMessage,
    buildUserParts,
    systemPrompt,
    type ReviewContext,
} from './prompt.js';
import {REVIEW_FORMAT} from './schema.js';

export type {ReviewError} from './output.js';

/**
A local server (Ollama, LM Studio) takes no key; the SDK needs one, so it gets a placeholder.
*/
const LOCAL_KEY = 'local';

/**
One client per call; `credentials: 'omit'` keeps the user's provider web cookies off API requests.
*/
function makeClient(options: {apiKey: string; baseUrl: string}): OpenAI {
    // DangerouslyAllowBrowser is required in an extension service worker. It is acceptable
    // because the key is the user's own and never leaves their machine except to the configured OpenAI-compatible provider.
    return new OpenAI({
        apiKey: options.apiKey.trim() === '' && isLocal(options.baseUrl) ? LOCAL_KEY : options.apiKey,
        // eslint-disable-next-line @typescript-eslint/naming-convention -- OpenAI SDK option name
        baseURL: options.baseUrl,
        dangerouslyAllowBrowser: true,
        fetchOptions: {credentials: 'omit'},
    });
}

type ListedModel = {id: string; type?: unknown};

/**
 GET /models, accepting both list shapes: OpenAI's {object: 'list', data: [...]} and Together's bare
 array. (The SDK's models.list() only reads `data`, so it silently sees no models on Together.)
 */
async function fetchModelList(c: OpenAI): Promise<ListedModel[]> {
    const body: unknown = await c.get('/models');
    const items: unknown = Array.isArray(body) ? body : (body as {data?: unknown} | null)?.data;
    return Array.isArray(items) ? items.filter((m): m is ListedModel => typeof (m as {id?: unknown} | null)?.id === 'string') : [];
}

export function mapError(error: unknown): ReviewError {
    const message = safeMessage(error);
    if (error instanceof OpenAI.AuthenticationError) {
        return {kind: 'auth', message};
    }

    if (error instanceof OpenAI.RateLimitError) {
        return {kind: 'rate-limit', message};
    }

    // APIConnectionTimeoutError subclasses APIConnectionError, so timeouts land here.
    if (error instanceof OpenAI.APIConnectionError) {
        return {kind: 'network', message};
    }

    if (error instanceof OpenAI.NotFoundError) {
        return {kind: 'bad-model', message: `${message} Check the base URL and the exact model id.`};
    }

    // Some models only take some effort values (DeepSeek-V4.1-Flash on Together rejects "medium"
    // with a 400); the provider's text says which values work, so it is kept after the advice.
    if (error instanceof OpenAI.BadRequestError && /reasoning[\s._]?effort/iu.test(message)) {
        return {kind: 'bad-model', message: `The model rejected the reasoning effort setting. Pick another reasoning effort in the extension options. (${message})`};
    }

    // Any other API failure (400, 403, 5xx...) is reported as "network" with the SDK's
    // message: the panel only needs a readable one-liner, and the union has no better fit.
    // eslint-disable-next-line unicorn/prefer-ternary -- one `if` per error class reads clearer than a nested ternary
    if (error instanceof OpenAI.APIError) {
        return {kind: 'network', message};
    }

    // Non-API errors thrown by the SDK while parsing the structured output.
    return {kind: 'bad-output', message};
}

function phaseOf(event: {type: string; item?: {type?: string}}): Phase | undefined {
    if (event.type === 'response.created' || event.type === 'response.in_progress') {
        return 'started';
    }

    if (event.type.startsWith('response.reasoning') || (event.type === 'response.output_item.added' && event.item?.type === 'reasoning')) {
        return 'thinking';
    }

    return event.type === 'response.output_text.delta' ? 'writing' : undefined;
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
 Only OpenAI takes prompt_cache_key; other OpenAI-compatible providers may reject unknown fields.
 */
function openAiCacheKey(o: {baseUrl: string; cacheKey?: string}): string | undefined {
    return o.cacheKey !== undefined && o.cacheKey !== '' && originOf(o.baseUrl) === 'https://api.openai.com' ? o.cacheKey : undefined;
}

/**
True for OpenAI's GPT-5.6 and later: they cache a prompt only up to a marked breakpoint, and never cache top-level
`instructions`. Earlier models cache on their own and reject `prompt_cache_options` with a 400.
*/
export function hasCacheBreakpoints(o: {baseUrl: string; model: string}): boolean {
    const version = /^gpt-(?<major>\d+)(?:\.(?<minor>\d+))?(?:-|$)/u.exec(o.model)?.groups;
    if (!version || originOf(o.baseUrl) !== 'https://api.openai.com') {
        return false;
    }

    const major = Number(version.major);
    return major > 5 || (major === 5 && Number(version.minor ?? 0) >= 6);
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
        prompt_cache_options: {mode: 'explicit' as const},
        input: [
            {role: 'developer' as const, content: [{type: 'input_text' as const, text: systemPrompt(scale)}]},
            {
                role: 'user' as const,
                content: [
                    {type: 'input_text' as const, text: `${pad}\n`, prompt_cache_breakpoint: {mode: 'explicit' as const}},
                    {type: 'input_text' as const, text: review},
                ],
            },
        ],
    };
    /* eslint-enable @typescript-eslint/naming-convention */
}

/**
A 400 naming one of the prompt-cache fields: the model does not take them after all.
*/
function isCacheFieldRejected(error: unknown): boolean {
    return error instanceof OpenAI.BadRequestError && `${error.param ?? ''} ${error.message}`.includes('prompt_cache');
}

const NOT_FOUND_RETRY_MS = 500;

/**
 Together intermittently answers a valid model with a bare "404 Not Found (POST /v1/responses)"
 (about 1 call in 8); a moment later the same call works. Its answers for a really unknown model are
 its HTML 404 page or a JSON model-not-found error, which are not retried.
 */
function isTransientNotFound(error: unknown): boolean {
    return error instanceof OpenAI.NotFoundError && error.code !== 'model_not_found' && !/<html|model/iu.test(error.message);
}

export async function reviewCode(
    s: Snapshot,
    ctx: ReviewContext,
    options: {
        apiKey: string; model: string; baseUrl: string; reasoningEffort: ReasoningEffort; scale: ScoreScale; cacheKey?: string; onPhase?: (p: Phase) => void;
    },
    client?: OpenAI,
): Promise<Review | ReviewError> {
    if (isMissingKey(options)) {
        return {kind: 'no-key', message: 'No API key set. Add one in the extension options.'};
    }

    if (s.code.length > MAX_CODE_CHARS) {
        return {kind: 'too-large', message: `Code is ${s.code.length} characters; the limit is ${MAX_CODE_CHARS}.`};
    }

    if (isAnthropic(options.baseUrl)) {
        return reviewWithClaude(s, ctx, options);
    }

    const c = client ?? makeClient(options);

    let response;
    try {
    // Streaming keeps bytes flowing: Chrome kills an MV3 worker whose fetch gets no response for 30 s,
    // and a reasoning model can think that long before the first byte of a non-streamed reply.
        options.onPhase?.('sending');
        const cacheKey = openAiCacheKey(options);
        const request = async (hasBreakpoints = hasCacheBreakpoints(options) && !rejectsBreakpoints.has(modelKey(options))) => {
            const stream = c.responses.stream({
                model: options.model,
                ...promptFields(s, ctx, options.scale, hasBreakpoints),
                text: {format: REVIEW_FORMAT},
                reasoning: {effort: options.reasoningEffort},
                // Valid reviews use under 1k tokens; the cap bounds a runaway (it then ends as 'incomplete').
                // eslint-disable-next-line @typescript-eslint/naming-convention -- OpenAI Responses API field name
                max_output_tokens: 4000,
                store: false,
                // Only OpenAI takes this; other providers may reject unknown fields.
                // eslint-disable-next-line @typescript-eslint/naming-convention -- OpenAI Responses API field name
                ...(cacheKey !== undefined && {prompt_cache_key: cacheKey}),
            });
            stream.on('event', event => {
                const phase = phaseOf(event);
                if (phase !== undefined) {
                    options.onPhase?.(phase);
                }
            });
            return stream.finalResponse();
        };

        response = await request().catch(async (error: unknown) => {
            // A model that turned out not to take cache breakpoints: once more without them.
            if (isCacheFieldRejected(error) && hasCacheBreakpoints(options)) {
                rejectsBreakpoints.add(modelKey(options));
                return request(false);
            }

            if (!isTransientNotFound(error)) {
                throw error;
            }

            await new Promise(resolve => {
                setTimeout(resolve, NOT_FOUND_RETRY_MS);
            });
            return request();
        });
        options.onPhase?.('checking');
    } catch (error) {
        return mapError(error);
    }

    for (const item of response.output ?? []) {
        if (item.type !== 'message') {
            continue;
        }

        for (const part of item.content) {
            if (part.type === 'refusal') {
                return {kind: 'refusal', message: part.refusal};
            }
        }
    }

    if (response.status === 'incomplete') {
        const reason = response.incomplete_details?.reason ?? 'unknown';
        return {kind: 'incomplete', message: `The model's response was cut off (${reason}).`};
    }

    const p = response.output_parsed;
    return p ? buildReview(s, p, {servedBy: response.model, usage: mapUsage(response.usage), scale: options.scale}) : {kind: 'bad-output', message: NO_STRUCTURED_REVIEW};
}

/**
 Checks the key and model name against an OpenAI-compatible provider without generating anything.
 Returns null when OK. Some providers don't implement GET /models/{id}, so a failed retrieve
 falls back to listing models and looking for the id.
 */
export async function checkKey(
    options: {apiKey: string; model: string; baseUrl: string},
    client?: OpenAI,
): Promise<ReviewError | null> {
    if (isMissingKey(options)) {
        return {kind: 'no-key', message: 'No API key set.'};
    }

    if (isAnthropic(options.baseUrl)) {
        return checkKeyWithClaude(options);
    }

    const c = client ?? makeClient(options);
    try {
        await c.models.retrieve(options.model);
        return null;
    } catch (error) {
    // A bad key or a connection failure won't be fixed by listing; anything else might be a missing endpoint.
        if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.APIConnectionError) {
            return mapError(error);
        }

        const wanted = options.model.toLowerCase();
        const similar: string[] = [];
        try {
            for (const m of await fetchModelList(c)) {
                if (m.id === options.model) {
                    return null;
                }

                // Catch a missing org prefix ("DeepSeek-V4.1-Flash" vs "deepseek-ai/DeepSeek-V4.1-Flash") or wrong case.
                const id = m.id.toLowerCase();
                if (id === wanted || id.endsWith(`/${wanted}`)) {
                    similar.push(m.id);
                }
            }
        } catch (listError) {
            return mapError(listError);
        }

        const hint = similar.length > 0 ? ` Did you mean ${similar.slice(0, 3).map(id => `"${id}"`).join(' or ')}?` : '';
        return {kind: 'bad-model', message: `Model "${options.model}" isn't offered by this provider.${hint}`};
    }
}

// Providers that label model types (Together) are filtered by type; others (OpenAI) by id.
const TEXT_TYPES = new Set(['chat', 'language', 'code']);
const NON_TEXT_ID = /embed|whisper|tts|dall-e|image|moderation|realtime|transcribe|audio|rerank|sora/iu;

/**
 Lists the provider's text-generation models (sorted, de-duplicated) for the options page dropdown.
 */
export async function listModels(
    options: {apiKey: string; baseUrl: string},
    client?: OpenAI,
): Promise<ReviewError | {models: string[]}> {
    if (isMissingKey(options)) {
        return {kind: 'no-key', message: 'No API key set.'};
    }

    if (isAnthropic(options.baseUrl)) {
        return listClaudeModels(options);
    }

    const c = client ?? makeClient(options);
    const ids = new Set<string>();
    try {
        for (const m of await fetchModelList(c)) {
            const {type} = m;
            const isText = typeof type === 'string' ? TEXT_TYPES.has(type) : !NON_TEXT_ID.test(m.id);
            if (isText) {
                ids.add(m.id);
            }
        }
    } catch (error) {
        return mapError(error);
    }

    return {models: [...ids].sort((a, b) => a.localeCompare(b))};
}

export {type ReviewContext} from './prompt.js';
