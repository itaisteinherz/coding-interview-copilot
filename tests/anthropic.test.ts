import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import {zodOutputFormat} from '@anthropic-ai/sdk/helpers/zod';
import {
    checkKeyWithClaude,
    listClaudeModels,
    reviewWithClaude,
} from '../src/review/anthropic.js';
import {reviewSchema} from '../src/review/schema.js';
import {buildUserMessage, systemPrompt} from '../src/review/prompt.js';
import {LEGACY_SCALE} from '../src/shared/score.js';
import type {Review} from '../src/shared/types.js';
import type {ReviewError} from '../src/review/output.js';

const snap = {
    code: 'def f():\n  pass', language: 'python', versionId: 7, capturedAt: 0,
};
const ctx = {problem: 'P', previousQuestions: ['old'], pack: null};
const options = {
    apiKey: 'sk-ant-test', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', reasoningEffort: 'medium' as const,
    scale: LEGACY_SCALE,
};
const parsed = {
    score: 4.3,
    issues: [{
        line: 2, endLine: 9, severity: 'info', category: 'style', message: 'm',
    }],
    summary: {
        overall: 'Works, but the helper is never called.',
        strengths: 'Clear names and a simple loop.',
        weaknesses: 'Dead helper function.',
        complexity: 'O(n) time, O(1) space.',
    },
    questions: [{question: 'q', why: 'w', lines: [1]}],
};
const message = (extra: object = {}) => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5-served',
    stop_reason: 'end_turn',
    stop_details: null,
    content: [{type: 'thinking', thinking: '', signature: 's'}, {type: 'text', text: JSON.stringify(parsed)}],
    usage: {
        input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 300,
    },
    ...extra,
});

// The fake's `final` stands in for the stream's final message; `events` are replayed through 'streamEvent'.
const fake = (final: (parameters: any) => any, events: object[] = []) => {
    const stream = vi.fn((_parameters: any) => {
        let handler: (event: object) => void = () => {};
        return {
            on(name: string, fn: (event: object) => void) {
                if (name === 'streamEvent') {
                    handler = fn;
                }
            },
            async finalMessage() {
                for (const event of events) {
                    handler(event);
                }

                return final(_parameters);
            },
        };
    });
    return {client: {beta: {messages: {stream}}} as unknown as Anthropic, stream};
};

const isError = (r: Review | ReviewError): r is ReviewError => 'kind' in r;
const plainFormat = () => {
    const {parse: _parse, ...format} = zodOutputFormat(reviewSchema);
    return format;
};

describe('reviewWithClaude request', () => {
    it('sends the review request with effort, structured output, caching and no thinking or temperature', async () => {
        const {client, stream} = fake(() => message());
        await reviewWithClaude(snap, ctx, options, client);
        const parameters = stream.mock.calls[0][0];
        expect(parameters).toEqual({
            model: 'claude-opus-5-5',
            system: systemPrompt(LEGACY_SCALE),
            messages: [{role: 'user', content: buildUserMessage(snap, ctx)}],
            max_tokens: 16_000,
            output_config: {effort: 'medium', format: plainFormat()},
            cache_control: {type: 'ephemeral'},
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
        });
        expect(parameters).not.toHaveProperty('thinking');
        expect(parameters).not.toHaveProperty('temperature');
    });

    it('sends the chosen reasoning effort', async () => {
        const {client, stream} = fake(() => message());
        await reviewWithClaude(snap, ctx, {...options, reasoningEffort: 'low'}, client);
        expect(stream.mock.calls[0][0].output_config.effort).toBe('low');
    });

    it.each(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-fable-5-2', 'claude-fable-5-1'])('asks for server-side fallbacks on %s', async model => {
        const {client, stream} = fake(() => message());
        await reviewWithClaude(snap, ctx, {...options, model}, client);
        expect(stream.mock.calls[0][0]).toMatchObject({betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default'});
    });

    it('sends no fallbacks for claude-haiku-5-5', async () => {
        const {client, stream} = fake(() => message());
        await reviewWithClaude(snap, ctx, {...options, model: 'claude-haiku-5-5'}, client);
        const parameters = stream.mock.calls[0][0];
        expect(parameters).not.toHaveProperty('betas');
        expect(parameters).not.toHaveProperty('fallbacks');
    });
});

describe('reviewWithClaude phases', () => {
    it('maps stream events to phases, sending first and checking last', async () => {
        const phases: string[] = [];
        const events = [
            {type: 'message_start', message: {}},
            {type: 'content_block_start', index: 0, content_block: {type: 'thinking', thinking: '', signature: ''}},
            {type: 'content_block_stop', index: 0},
            {type: 'content_block_start', index: 1, content_block: {type: 'text', text: ''}},
            {type: 'content_block_delta', index: 1, delta: {type: 'text_delta', text: '{'}},
            {type: 'content_block_stop', index: 1},
            {type: 'message_delta', delta: {stop_reason: 'end_turn'}},
            {type: 'message_stop'},
        ];
        const {client} = fake(() => message(), events);
        await reviewWithClaude(snap, ctx, {
            ...options, onPhase(p) {
                phases.push(p);
            },
        }, client);
        expect(phases).toEqual(['sending', 'started', 'thinking', 'writing', 'checking']);
    });
});

describe('reviewWithClaude result', () => {
    it('builds a review from the final text: score normalized, lines clamped, servedBy and usage', async () => {
        const {client} = fake(() => message());
        const r = await reviewWithClaude(snap, ctx, options, client) as Review;
        expect(r.score).toBe(4.5);
        expect(r.summary).toEqual(parsed.summary);
        expect(r.issues.map(i => [i.line, i.endLine])).toEqual([[2, 2]]);
        expect(r.questions).toEqual(parsed.questions);
        expect(r.servedBy).toBe('claude-opus-5-5-served');
        expect(r.reviewedCode).toBe(snap.code);
        expect(r.reviewedVersionId).toBe(7);
        expect(r.usage).toEqual({
            input: 125, cached: 20, output: 300, reasoning: 0,
        });
    });

    it('normalizes the score on the configured scale, stamps that scale and sends its rubric', async () => {
        const scale = {min: 0, max: 100};
        const {client, stream} = fake(() => message({content: [{type: 'text', text: JSON.stringify({...parsed, score: 73.4})}]}));
        const r = await reviewWithClaude(snap, ctx, {...options, scale}, client) as Review;
        expect([r.score, r.scale]).toEqual([73, scale]);
        expect(stream.mock.calls[0][0].system).toBe(systemPrompt(scale));
    });

    it('treats missing cache counts as zero', async () => {
        const {client} = fake(() => message({
            usage: {
                input_tokens: 10, cache_read_input_tokens: null, cache_creation_input_tokens: null, output_tokens: 3,
            },
        }));
        const r = await reviewWithClaude(snap, ctx, options, client) as Review;
        expect(r.usage).toEqual({
            input: 10, cached: 0, output: 3, reasoning: 0,
        });
    });

    it('reads only the text after the last fallback block', async () => {
        const {client} = fake(() => message({
            content: [
                {type: 'text', text: '{"score": 2, "iss'},
                {type: 'fallback', from: {model: 'claude-opus-5-5'}, to: {model: 'claude-opus-5'}},
                {type: 'text', text: JSON.stringify(parsed)},
            ],
            model: 'claude-opus-5',
        }));
        const r = await reviewWithClaude(snap, ctx, options, client) as Review;
        expect(r.score).toBe(4.5);
        expect(r.servedBy).toBe('claude-opus-5');
    });
});

describe('reviewWithClaude failures', () => {
    it('refusal', async () => {
        const {client} = fake(() => message({
            stop_reason: 'refusal', stop_details: {type: 'refusal', category: 'cyber', explanation: 'Declined.'}, content: [],
        }));
        expect(await reviewWithClaude(snap, ctx, options, client)).toMatchObject({kind: 'refusal'});
    });

    it('incomplete when cut off at max_tokens', async () => {
        const {client} = fake(() => message({stop_reason: 'max_tokens', content: [{type: 'text', text: '{"score": 4'}]}));
        expect(await reviewWithClaude(snap, ctx, options, client)).toMatchObject({kind: 'incomplete'});
    });

    it('bad-output when the text is not JSON', async () => {
        const {client} = fake(() => message({content: [{type: 'text', text: 'Here is my review'}]}));
        expect(await reviewWithClaude(snap, ctx, options, client)).toMatchObject({kind: 'bad-output'});
    });

    it('bad-output when the JSON does not match the schema', async () => {
        const {client} = fake(() => message({content: [{type: 'text', text: JSON.stringify({score: 4})}]}));
        expect(await reviewWithClaude(snap, ctx, options, client)).toMatchObject({kind: 'bad-output'});
    });

    it('bad-output for a degenerate review', async () => {
        const junk = {...parsed, summary: {...parsed.summary, overall: '...'}};
        const {client} = fake(() => message({content: [{type: 'text', text: JSON.stringify(junk)}]}));
        const r = await reviewWithClaude(snap, ctx, options, client);
        expect(isError(r) && r.kind).toBe('bad-output');
    });
});

describe('reviewWithClaude errors', () => {
    const failing = (error: unknown) => fake(() => {
        throw error;
    }).client;
    const headers = new Headers();

    it.each([
        ['auth', new Anthropic.AuthenticationError(401, {}, 'invalid x-api-key', headers)],
        ['rate-limit', new Anthropic.RateLimitError(429, {}, 'slow down', headers)],
        ['network', new Anthropic.APIConnectionError({message: 'Connection error.'})],
        ['bad-model', new Anthropic.NotFoundError(404, {}, 'model: claude-nope', headers)],
        ['network', new Anthropic.BadRequestError(400, {}, 'bad request', headers)],
        ['network', new Anthropic.InternalServerError(500, {}, 'overloaded', headers)],
    ])('maps to %s', async (kind, error) => {
        expect(await reviewWithClaude(snap, ctx, options, failing(error))).toMatchObject({kind});
    });

    it('never surfaces an HTML error page', async () => {
        const page = '<!DOCTYPE html><html><body>{"sessionToken":"ses_SECRET"}</body></html>';
        const r = await reviewWithClaude(snap, ctx, options, failing(new Anthropic.InternalServerError(502, undefined, page, headers))) as ReviewError;
        expect(r.message).toBe('502 The provider returned a web page instead of an API response.');
    });
});

describe('checkKeyWithClaude', () => {
    const models = (retrieve: any) => ({models: {retrieve}}) as unknown as Anthropic;

    it('ok when the model can be retrieved', async () => {
        const retrieve = vi.fn().mockResolvedValue({id: 'claude-opus-5-5'});
        expect(await checkKeyWithClaude(options, models(retrieve))).toBeNull();
        expect(retrieve).toHaveBeenCalledWith('claude-opus-5-5');
    });

    it('bad-model on a 404', async () => {
        expect(await checkKeyWithClaude(options, models(async () => {
            throw new Anthropic.NotFoundError(404, {}, 'not found', new Headers());
        }))).toMatchObject({kind: 'bad-model'});
    });

    it('auth on a bad key', async () => {
        expect(await checkKeyWithClaude(options, models(async () => {
            throw new Anthropic.AuthenticationError(401, {}, 'invalid x-api-key', new Headers());
        }))).toMatchObject({kind: 'auth'});
    });
});

describe('listClaudeModels', () => {
    it('returns the sorted ids', async () => {
        async function * list() {
            yield {id: 'claude-sonnet-5-5'};
            yield {id: 'claude-haiku-5-5'};
            yield {id: 'claude-opus-5-5'};
        }

        const client = {models: {list}} as unknown as Anthropic;
        expect(await listClaudeModels(options, client)).toEqual({models: ['claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5']});
    });

    it('maps list failures', async () => {
        const client = {
            models: {
                list() {
                    throw new Anthropic.AuthenticationError(401, {}, 'invalid x-api-key', new Headers());
                },
            },
        } as unknown as Anthropic;
        expect(await listClaudeModels(options, client)).toMatchObject({kind: 'auth'});
    });
});

describe('Anthropic base URL', () => {
    it('uses only the origin, so a base URL ending in /v1 does not request /v1/v1/messages', async () => {
        const urls: string[] = [];
        const orig = fetch;
        globalThis.fetch = (async (u: any) => {
            urls.push(String(u instanceof Request ? u.url : u));
            return new Response('{}', {status: 400});
        }) as any;
        try {
            await reviewWithClaude(snap, ctx, {...options, baseUrl: 'https://api.anthropic.com/v1'});
            await checkKeyWithClaude({...options, baseUrl: 'https://api.anthropic.com/v1/'});
        } finally {
            globalThis.fetch = orig;
        }

        expect(urls[0]).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages/u);
        expect(urls[1]).toBe('https://api.anthropic.com/v1/models/claude-opus-5-5');
    });
});
