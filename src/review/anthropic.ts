import Anthropic from '@anthropic-ai/sdk';
import {zodOutputFormat} from '@anthropic-ai/sdk/helpers/zod';
import {type ReasoningEffort, originOf} from '../settings.js';
import type {
    Phase,
    Review,
    Snapshot,
    Usage,
} from '../shared/types.js';
import type {ScoreScale} from '../shared/score.js';
import {
    NO_STRUCTURED_REVIEW,
    type ReviewError,
    buildReview,
    safeMessage,
} from './output.js';
import {buildUserMessage, systemPrompt, type ReviewContext} from './prompt.js';
import {reviewSchema} from './schema.js';

/**
One client per call; `credentials: 'omit'` keeps the user's claude.ai cookies off API requests.
*/
function makeClient(options: {apiKey: string; baseUrl: string}): Anthropic {
    // DangerouslyAllowBrowser is required in an extension service worker. It is acceptable
    // because the key is the user's own and is sent only to the Anthropic API.
    return new Anthropic({
        apiKey: options.apiKey,
        // The SDK appends /v1/... itself, so a base URL ending in /v1 would request /v1/v1/messages.
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Anthropic SDK option name
        baseURL: originOf(options.baseUrl),
        dangerouslyAllowBrowser: true,
        fetchOptions: {credentials: 'omit'},
    });
}

// Without `parse`, so the SDK does not parse the text itself: it would throw on a refused or
// cut-off reply before stop_reason could be checked.
const {parse: _parse, ...REVIEW_OUTPUT_FORMAT} = zodOutputFormat(reviewSchema);

// Models with server-side refusal fallbacks (Claude Haiku 5.5 has none), per Anthropic's docs.
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-fable-5-2', 'claude-fable-5-1']);

function mapClaudeError(error: unknown): ReviewError {
    const message = safeMessage(error);
    if (error instanceof Anthropic.AuthenticationError) {
        return {kind: 'auth', message};
    }

    if (error instanceof Anthropic.RateLimitError) {
        return {kind: 'rate-limit', message};
    }

    if (error instanceof Anthropic.APIConnectionError) {
        return {kind: 'network', message};
    }

    if (error instanceof Anthropic.NotFoundError) {
        return {kind: 'bad-model', message: `${message} Check the base URL and the exact model id.`};
    }

    // As in the OpenAI client: any other API failure is reported as "network" with its message.
    // eslint-disable-next-line unicorn/prefer-ternary -- one `if` per error class reads clearer than a nested ternary
    if (error instanceof Anthropic.APIError) {
        return {kind: 'network', message};
    }

    return {kind: 'bad-output', message};
}

function phaseOf(event: Anthropic.Beta.BetaRawMessageStreamEvent): Phase | undefined {
    if (event.type === 'message_start') {
        return 'started';
    }

    if (event.type === 'content_block_start' && event.content_block.type === 'thinking') {
        return 'thinking';
    }

    return event.type === 'content_block_delta' && event.delta.type === 'text_delta' ? 'writing' : undefined;
}

function mapUsage(u: Anthropic.Beta.BetaUsage): Usage {
    const cached = u.cache_read_input_tokens ?? 0;
    return {
        input: u.input_tokens + cached + (u.cache_creation_input_tokens ?? 0),
        cached,
        output: u.output_tokens,
        reasoning: 0,
    };
}

/**
The reply text. After a server-side fallback, only the text after the last fallback block is the
fallback model's answer; text before it is the declined model's partial output.
*/
function replyText(content: Anthropic.Beta.BetaContentBlock[]): string {
    const afterFallback = content.map(b => b.type).lastIndexOf('fallback') + 1;
    return content.slice(afterFallback).map(b => (b.type === 'text' ? b.text : '')).join('');
}

export async function reviewWithClaude(
    s: Snapshot,
    ctx: ReviewContext,
    options: {
        apiKey: string; model: string; baseUrl: string; reasoningEffort: ReasoningEffort; scale: ScoreScale; onPhase?: (p: Phase) => void;
    },
    client?: Anthropic,
): Promise<Review | ReviewError> {
    const c = client ?? makeClient(options);
    let message;
    try {
        // Streaming keeps bytes flowing, so Chrome does not kill the MV3 worker during a long think.
        options.onPhase?.('sending');
        const stream = c.beta.messages.stream({
            model: options.model,
            system: systemPrompt(options.scale),
            messages: [{role: 'user', content: buildUserMessage(s, ctx)}],
            // eslint-disable-next-line @typescript-eslint/naming-convention -- Claude API field name
            max_tokens: 16_000,
            // eslint-disable-next-line @typescript-eslint/naming-convention -- Claude API field name
            output_config: {effort: options.reasoningEffort, format: REVIEW_OUTPUT_FORMAT},
            // eslint-disable-next-line @typescript-eslint/naming-convention -- Claude API field name
            cache_control: {type: 'ephemeral'},
            ...(FALLBACK_MODELS.has(options.model) && {betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const}),
        });
        stream.on('streamEvent', event => {
            const phase = phaseOf(event);
            if (phase !== undefined) {
                options.onPhase?.(phase);
            }
        });
        message = await stream.finalMessage();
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
export async function checkKeyWithClaude(
    options: {apiKey: string; model: string; baseUrl: string},
    client?: Anthropic,
): Promise<ReviewError | null> {
    const c = client ?? makeClient(options);
    try {
        await c.models.retrieve(options.model);
        return null;
    } catch (error) {
        return mapClaudeError(error);
    }
}

export async function listClaudeModels(
    options: {apiKey: string; baseUrl: string},
    client?: Anthropic,
): Promise<ReviewError | {models: string[]}> {
    const c = client ?? makeClient(options);
    const ids: string[] = [];
    try {
        for await (const m of c.models.list()) {
            ids.push(m.id);
        }
    } catch (error) {
        return mapClaudeError(error);
    }

    return {models: ids.sort((a, b) => a.localeCompare(b))};
}
