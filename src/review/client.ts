import OpenAI from 'openai';
import {normalizeScore} from '../shared/score.js';
import type {Review, Snapshot} from '../shared/types.js';
import {SYSTEM_PROMPT, buildUserMessage, type ReviewContext} from './prompt.js';
import {REVIEW_FORMAT} from './schema.js';

export type ReviewError = {
    kind: 'no-key' | 'auth' | 'rate-limit' | 'network' | 'refusal' | 'incomplete' | 'bad-output' | 'too-large';
    message: string;
};

const MAX_CODE_CHARS = 100_000;

export function mapError(error: unknown): ReviewError {
    const message = error instanceof Error ? error.message : String(error);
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

    // Any other API failure (400, 403, 404, 5xx...) is reported as "network" with the SDK's
    // message: the panel only needs a readable one-liner, and the union has no better fit.
    // eslint-disable-next-line unicorn/prefer-ternary -- one `if` per error class reads clearer than a nested ternary
    if (error instanceof OpenAI.APIError) {
        return {kind: 'network', message};
    }

    // Non-API errors thrown by the SDK while parsing the structured output.
    return {kind: 'bad-output', message};
}

export async function reviewCode(
    s: Snapshot,
    ctx: ReviewContext,
    options: {apiKey: string; model: string; baseUrl: string},
    client?: OpenAI,
): Promise<Review | ReviewError> {
    if (options.apiKey.trim() === '') {
        return {kind: 'no-key', message: 'No API key set. Add one in the extension options.'};
    }

    if (s.code.length > MAX_CODE_CHARS) {
        return {kind: 'too-large', message: `Code is ${s.code.length} characters; the limit is ${MAX_CODE_CHARS}.`};
    }

    // DangerouslyAllowBrowser is required in an extension service worker. It is acceptable
    // because the key is the user's own and never leaves their machine except to the configured OpenAI-compatible provider.
    // eslint-disable-next-line @typescript-eslint/naming-convention -- OpenAI SDK option name
    const c = client ?? new OpenAI({apiKey: options.apiKey, baseURL: options.baseUrl, dangerouslyAllowBrowser: true});

    let response;
    try {
    // Streaming keeps bytes flowing: Chrome kills an MV3 worker whose fetch gets no response for 30 s,
    // and a reasoning model can think that long before the first byte of a non-streamed reply.
        response = await c.responses.stream({
            model: options.model,
            instructions: SYSTEM_PROMPT,
            input: buildUserMessage(s, ctx),
            text: {format: REVIEW_FORMAT},
            reasoning: {effort: 'medium'},
            // eslint-disable-next-line @typescript-eslint/naming-convention -- OpenAI Responses API field name
            max_output_tokens: 16_000,
            store: false,
        }).finalResponse();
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
    if (!p) {
        return {kind: 'bad-output', message: 'The model returned no structured review.'};
    }

    return {
        score: normalizeScore(p.score),
        scoreRationale: p.scoreRationale,
        issues: p.issues,
        questions: p.questions,
        reviewedVersionId: s.versionId,
        reviewedAt: Date.now(),
        servedBy: response.model,
    };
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
    if (options.apiKey.trim() === '') {
        return {kind: 'no-key', message: 'No API key set.'};
    }

    // eslint-disable-next-line @typescript-eslint/naming-convention -- OpenAI SDK option name
    const c = client ?? new OpenAI({apiKey: options.apiKey, baseURL: options.baseUrl, dangerouslyAllowBrowser: true});
    try {
        await c.models.retrieve(options.model);
        return null;
    } catch (error) {
    // A bad key or a connection failure won't be fixed by listing; anything else might be a missing endpoint.
        if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.APIConnectionError) {
            return mapError(error);
        }

        try {
            for await (const m of c.models.list()) {
                if (m.id === options.model) {
                    return null;
                }
            }
        } catch (listError) {
            return mapError(listError);
        }

        return mapError(error);
    }
}

export {type ReviewContext} from './prompt.js';
