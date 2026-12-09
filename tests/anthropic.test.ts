import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {
    REVIEW_OUTPUT_FORMAT,
    readMessageStream,
    reviewWithClaude,
} from '../src/review/anthropic.js';
import {retryDelay} from '../src/review/http.js';
import {
    ANTHROPIC_VERSION,
    checkKeyWithClaude,
    listClaudeModels,
} from '../src/review/models.js';
import {buildUserParts, systemPrompt} from '../src/review/prompt.js';
import type {ScoreScale} from '../src/shared/score.js';
import type {Review, ReviewError} from '../src/shared/types.js';

const LEGACY_SCALE: ScoreScale = {min: 1, max: 6};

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
    changeSummary: 'Added placeholder helper function',
    questions: [{question: 'q', why: 'w', lines: [1]}],
};

type Event = {type: string; [key: string]: unknown};

/**
The events of a streamed reply: the given blocks (text in two deltas), then the stop reason and usage.
*/
type ReplyOptions = {
    blocks?: Array<Record<string, any>>;
    stopReason?: string;
    stopDetails?: unknown;
    model?: string;
    usage?: Record<string, number | null>;
    outputTokens?: number;
};

function reply({
    blocks = [{type: 'thinking', thinking: ''}, {type: 'text', text: JSON.stringify(parsed)}],
    stopReason = 'end_turn',
    stopDetails = null,
    model = 'claude-opus-5-5-served',
    usage = {input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 5},
    outputTokens = 300,
}: ReplyOptions = {}): Event[] {
    const events: Event[] = [{
        type: 'message_start',
        message: {
            id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: {...usage, output_tokens: 1},
        },
    }, {type: 'ping'}];
    for (const [index, block] of blocks.entries()) {
        if (block.type === 'text') {
            const half = Math.floor(block.text.length / 2);
            events.push(
                {type: 'content_block_start', index, content_block: {type: 'text', text: ''}},
                {type: 'content_block_delta', index, delta: {type: 'text_delta', text: block.text.slice(0, half)}},
                {type: 'content_block_delta', index, delta: {type: 'text_delta', text: block.text.slice(half)}},
            );
        } else {
            events.push({type: 'content_block_start', index, content_block: block});
        }

        events.push({type: 'content_block_stop', index});
    }

    events.push(
        {type: 'message_delta', delta: {stop_reason: stopReason, stop_details: stopDetails}, usage: {output_tokens: outputTokens}},
        {type: 'message_stop'},
    );
    return events;
}

const sse = (events: Event[]) => events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');

/**
A body that arrives in chunks of `size` characters, so events straddle reads.
*/
function chunked(text: string, size = 7): ReadableStream<Uint8Array> {
    const bytes = new TextEncoder().encode(text);
    let at = 0;
    return new ReadableStream({
        pull(controller) {
            if (at >= bytes.length) {
                controller.close();
                return;
            }

            controller.enqueue(bytes.slice(at, at + size));
            at += size;
        },
    });
}

const streamed = (events: Event[]) => new Response(chunked(sse(events)), {status: 200, headers: {'content-type': 'text/event-stream'}});
const failure = (status: number, type: string, message: string, headers: Record<string, string> = {}) => Response.json({type: 'error', error: {type, message}}, {status, headers});

/**
A fetch that answers each call with the next response (the last one repeats), recording the calls.
*/
function fakeFetch(...responses: Array<Response | (() => Response) | Error>) {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => {
        const next = responses.length > 1 ? responses.shift()! : responses[0];
        if (next instanceof Error) {
            throw next;
        }

        return typeof next === 'function' ? next() : next;
    });
    const sleep = vi.fn(async (_ms: number) => {});
    return {transport: {fetch: fetch as unknown as typeof globalThis.fetch, sleep}, fetch, sleep};
}

const sent = (fetch: ReturnType<typeof fakeFetch>['fetch'], call = 0) => {
    const [url, init] = fetch.mock.calls[call];
    return {
        url, init, body: JSON.parse(typeof init.body === 'string' ? init.body : 'null'), headers: init.headers as Record<string, string>,
    };
};

const isError = (r: Review | ReviewError): r is ReviewError => 'kind' in r;
const userContent = () => {
    const {pad, review} = buildUserParts(snap, ctx);
    return [{type: 'text', text: `${pad}\n`, cache_control: {type: 'ephemeral'}}, {type: 'text', text: review}];
};

/**
A reply whose only block is this text, JSON-encoded unless it is already a string.
*/
const textReply = (value: unknown, extra: ReplyOptions = {}) => streamed(reply({...extra, blocks: [{type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value)}]}));
const parsedText = JSON.stringify(parsed);

describe('review output format', () => {
    it('is a closed JSON schema with every field required and no $schema or integer bounds', () => {
        const text = JSON.stringify(REVIEW_OUTPUT_FORMAT);
        expect(REVIEW_OUTPUT_FORMAT.type).toBe('json_schema');
        expect(text).not.toMatch(/\$schema|minimum|maximum/u);
        const schema = REVIEW_OUTPUT_FORMAT.schema as any;
        expect(schema).toMatchObject({type: 'object', additionalProperties: false, required: ['score', 'issues', 'summary', 'changeSummary', 'questions']});
        expect(schema.properties.issues.items).toMatchObject({additionalProperties: false, required: ['line', 'endLine', 'severity', 'category', 'message']});
        expect(schema.properties.issues.items.properties.line).toEqual({anyOf: [{type: 'integer'}, {type: 'null'}]});
        expect(schema.properties.summary.additionalProperties).toBe(false);
        expect(schema.properties.questions.items.properties.lines).toEqual({type: 'array', items: {type: 'integer'}});
    });
});

describe('reviewWithClaude request', () => {
    it('streams one POST to /v1/messages with the key, version, browser and fallback headers and no cookies', async () => {
        const {transport, fetch} = fakeFetch(streamed(reply()));
        await reviewWithClaude(snap, ctx, options, transport);
        const {url, init, headers} = sent(fetch);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(url).toBe('https://api.anthropic.com/v1/messages');
        expect(init).toMatchObject({method: 'POST', credentials: 'omit'});
        expect(headers).toEqual({
            accept: 'text/event-stream',
            'content-type': 'application/json',
            'x-api-key': 'sk-ant-test',
            'anthropic-version': ANTHROPIC_VERSION,
            'anthropic-dangerous-direct-browser-access': 'true',
            'anthropic-beta': 'server-side-fallback-2026-07-01',
        });
    });

    it('sends effort, structured output, caching and fallbacks, and no thinking or temperature', async () => {
        const {transport, fetch} = fakeFetch(streamed(reply()));
        await reviewWithClaude(snap, ctx, options, transport);
        const {body} = sent(fetch);
        expect(body).toEqual({
            model: 'claude-opus-5-5',
            system: [{type: 'text', text: systemPrompt(LEGACY_SCALE), cache_control: {type: 'ephemeral'}}],
            messages: [{role: 'user', content: userContent()}],
            max_tokens: 16_000,
            stream: true,
            output_config: {effort: 'medium', format: structuredClone(REVIEW_OUTPUT_FORMAT)},
            fallbacks: 'default',
        });
        expect(body).not.toHaveProperty('thinking');
        expect(body).not.toHaveProperty('temperature');
        expect(body).not.toHaveProperty('betas');
    });

    it('marks the system prompt and the pad\'s part of the message for caching, not the code', async () => {
        const {transport, fetch} = fakeFetch(streamed(reply()));
        await reviewWithClaude(snap, ctx, options, transport);
        const {body} = sent(fetch);
        expect(body).not.toHaveProperty('cache_control');
        expect(body.system).toEqual([{type: 'text', text: systemPrompt(LEGACY_SCALE), cache_control: {type: 'ephemeral'}}]);
        const {pad, review} = buildUserParts(snap, ctx);
        expect(body.messages[0].content).toEqual([
            {type: 'text', text: `${pad}\n`, cache_control: {type: 'ephemeral'}},
            {type: 'text', text: review},
        ]);
        expect(review).toContain('<candidate_code>');
        expect(pad).not.toContain('<candidate_code>');
    });

    it('sends the chosen reasoning effort', async () => {
        const {transport, fetch} = fakeFetch(streamed(reply()));
        await reviewWithClaude(snap, ctx, {...options, reasoningEffort: 'low'}, transport);
        expect(sent(fetch).body.output_config.effort).toBe('low');
    });

    it.each(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-fable-5-2', 'claude-fable-5-1'])('asks for server-side fallbacks on %s', async model => {
        const {transport, fetch} = fakeFetch(streamed(reply()));
        await reviewWithClaude(snap, ctx, {...options, model}, transport);
        expect(sent(fetch).body.fallbacks).toBe('default');
        expect(sent(fetch).headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01');
    });

    it('sends no fallbacks for claude-haiku-5-5', async () => {
        const {transport, fetch} = fakeFetch(streamed(reply()));
        await reviewWithClaude(snap, ctx, {...options, model: 'claude-haiku-5-5'}, transport);
        expect(sent(fetch).body).not.toHaveProperty('fallbacks');
        expect(sent(fetch).headers).not.toHaveProperty('anthropic-beta');
    });

    it('uses only the origin, so a base URL ending in /v1 does not request /v1/v1/messages', async () => {
        const {transport, fetch} = fakeFetch(streamed(reply()));
        await reviewWithClaude(snap, ctx, {...options, baseUrl: 'https://api.anthropic.com/v1'}, transport);
        expect(sent(fetch).url).toBe('https://api.anthropic.com/v1/messages');
    });
});

describe('reviewWithClaude phases', () => {
    it('maps stream events to phases, sending first and checking last', async () => {
        const phases: string[] = [];
        const {transport} = fakeFetch(streamed(reply()));
        await reviewWithClaude(snap, ctx, {
            ...options, onPhase(p) {
                phases.push(p);
            },
        }, transport);
        expect(phases.filter((p, i) => p !== phases[i - 1])).toEqual(['sending', 'started', 'thinking', 'writing', 'checking']);
    });
});

describe('reviewWithClaude result', () => {
    it('builds a review from the streamed text: score normalized, lines clamped, servedBy and usage', async () => {
        const {transport} = fakeFetch(streamed(reply()));
        const r = await reviewWithClaude(snap, ctx, options, transport) as Review;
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
        const {transport, fetch} = fakeFetch(textReply({...parsed, score: 73.4}));
        const r = await reviewWithClaude(snap, ctx, {...options, scale}, transport) as Review;
        expect([r.score, r.scale]).toEqual([73, scale]);
        expect(sent(fetch).body.system[0].text).toBe(systemPrompt(scale));
    });

    it('treats missing cache counts as zero', async () => {
        const {transport} = fakeFetch(streamed(reply({usage: {input_tokens: 10, cache_read_input_tokens: null, cache_creation_input_tokens: null}, outputTokens: 3})));
        const r = await reviewWithClaude(snap, ctx, options, transport) as Review;
        expect(r.usage).toEqual({
            input: 10, cached: 0, output: 3, reasoning: 0,
        });
    });

    it('reads only the text after the last fallback block, served by the fallback model', async () => {
        const {transport} = fakeFetch(streamed(reply({
            blocks: [
                {type: 'text', text: '{"score": 2, "iss'},
                {type: 'fallback', from: {model: 'claude-opus-5-5'}, to: {model: 'claude-opus-5'}},
                {type: 'text', text: parsedText},
            ],
            model: 'claude-opus-5-5',
        })));
        const r = await reviewWithClaude(snap, ctx, options, transport) as Review;
        expect(r.score).toBe(4.5);
        expect(r.servedBy).toBe('claude-opus-5');
    });
});

describe('reviewWithClaude failures', () => {
    it('refusal, with the explanation', async () => {
        const {transport} = fakeFetch(streamed(reply({blocks: [], stopReason: 'refusal', stopDetails: {type: 'refusal', category: 'cyber', explanation: 'Declined.'}})));
        expect(await reviewWithClaude(snap, ctx, options, transport)).toEqual({kind: 'refusal', message: 'Declined.'});
    });

    it('incomplete when cut off at max_tokens', async () => {
        const {transport} = fakeFetch(streamed(reply({blocks: [{type: 'text', text: '{"score": 4'}], stopReason: 'max_tokens'})));
        expect(await reviewWithClaude(snap, ctx, options, transport)).toMatchObject({kind: 'incomplete'});
    });

    it('bad-output when the text is not JSON', async () => {
        const {transport} = fakeFetch(streamed(reply({blocks: [{type: 'text', text: 'Here is my review'}]})));
        expect(await reviewWithClaude(snap, ctx, options, transport)).toMatchObject({kind: 'bad-output'});
    });

    it('bad-output when the JSON does not match the schema', async () => {
        const {transport} = fakeFetch(textReply({score: 4}));
        expect(await reviewWithClaude(snap, ctx, options, transport)).toMatchObject({kind: 'bad-output'});
    });

    it('bad-output for a degenerate review', async () => {
        const junk = {...parsed, summary: {...parsed.summary, overall: '...'}};
        const {transport} = fakeFetch(textReply(junk));
        const r = await reviewWithClaude(snap, ctx, options, transport);
        expect(isError(r) && r.kind).toBe('bad-output');
    });

    it('network when the stream reports an error midway, without retrying', async () => {
        const events = reply().slice(0, 4);
        events.push({type: 'error', error: {type: 'overloaded_error', message: 'Overloaded'}});
        const {transport, fetch} = fakeFetch(streamed(events));
        expect(await reviewWithClaude(snap, ctx, options, transport)).toEqual({kind: 'network', message: 'Overloaded'});
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('network when the stream ends before message_stop', async () => {
        const {transport} = fakeFetch(streamed(reply().slice(0, 5)));
        expect(await reviewWithClaude(snap, ctx, options, transport)).toMatchObject({kind: 'network'});
    });
});

describe('reviewWithClaude errors', () => {
    it.each([
        ['auth', 401, 'authentication_error', 'invalid x-api-key'],
        ['bad-model', 404, 'not_found_error', 'model: claude-nope'],
        ['network', 400, 'invalid_request_error', 'bad request'],
        ['network', 403, 'permission_error', 'no access'],
    ])('maps to %s on a %i, without retrying', async (kind, status, type, message) => {
        const {transport, fetch} = fakeFetch(failure(status, type, message));
        const r = await reviewWithClaude(snap, ctx, options, transport) as ReviewError;
        expect(r.kind).toBe(kind);
        expect(r.message).toContain(`${status} ${message}`);
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('rate-limit after the retries run out on 429', async () => {
        const {transport, fetch, sleep} = fakeFetch(() => failure(429, 'rate_limit_error', 'slow down', {'retry-after': '2'}));
        expect(await reviewWithClaude(snap, ctx, options, transport)).toEqual({kind: 'rate-limit', message: '429 slow down'});
        expect(fetch).toHaveBeenCalledTimes(3);
        expect(sleep.mock.calls.map(c => c[0])).toEqual([2000, 2000]);
    });

    it('recovers when a retry succeeds after an overload', async () => {
        const {transport, fetch} = fakeFetch(failure(529, 'overloaded_error', 'Overloaded'), streamed(reply()));
        const r = await reviewWithClaude(snap, ctx, options, transport);
        expect(isError(r)).toBe(false);
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('network after a dropped connection on every try', async () => {
        const {transport, fetch} = fakeFetch(new TypeError('Failed to fetch'));
        expect(await reviewWithClaude(snap, ctx, options, transport)).toEqual({kind: 'network', message: 'Connection error: Failed to fetch'});
        expect(fetch).toHaveBeenCalledTimes(3);
    });

    it('does not wait when the server asks for longer than 10 s', async () => {
        const {transport, fetch, sleep} = fakeFetch(() => failure(429, 'rate_limit_error', 'slow down', {'retry-after': '60'}));
        expect(await reviewWithClaude(snap, ctx, options, transport)).toMatchObject({kind: 'rate-limit'});
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(sleep).not.toHaveBeenCalled();
    });

    it('obeys x-should-retry', async () => {
        const noRetry = fakeFetch(() => failure(500, 'api_error', 'boom', {'x-should-retry': 'false'}));
        await reviewWithClaude(snap, ctx, options, noRetry.transport);
        expect(noRetry.fetch).toHaveBeenCalledTimes(1);
        const retry = fakeFetch(failure(400, 'invalid_request_error', 'try again', {'x-should-retry': 'true'}), streamed(reply()));
        await reviewWithClaude(snap, ctx, options, retry.transport);
        expect(retry.fetch).toHaveBeenCalledTimes(2);
    });

    it('never surfaces an HTML error page', async () => {
        const page = '<!DOCTYPE html><html><body>{"sessionToken":"ses_SECRET"}</body></html>';
        const {transport} = fakeFetch(() => new Response(page, {status: 502}));
        const r = await reviewWithClaude(snap, ctx, options, transport) as ReviewError;
        expect(r.message).toBe('502 The provider returned a web page instead of an API response.');
    });
});

describe('retryDelay', () => {
    it('prefers retry-after-ms, then retry-after, else backs off from 0.5 s', () => {
        expect(retryDelay(new Headers({'retry-after-ms': '250', 'retry-after': '3'}), 0)).toBe(250);
        expect(retryDelay(new Headers({'retry-after': '3'}), 0)).toBe(3000);
        const first = retryDelay(undefined, 0)!;
        const second = retryDelay(undefined, 1)!;
        expect(first).toBeGreaterThan(375);
        expect(first).toBeLessThanOrEqual(500);
        expect(second).toBeGreaterThan(750);
        expect(second).toBeLessThanOrEqual(1000);
    });
});

describe('readMessageStream', () => {
    it('accumulates text deltas and forwards thinking events across arbitrary chunk boundaries, and CRLF line endings', async () => {
        const events = reply({blocks: [{type: 'text', text: 'hello world'}]});
        events.splice(2, 0, {type: 'content_block_start', index: 9, content_block: {type: 'thinking'}}, {
            type: 'content_block_delta', index: 9, delta: {type: 'thinking_delta', thinking: 'hm'},
        });
        for (const size of [1, 3, 64]) {
            const seen: string[] = [];
            // eslint-disable-next-line no-await-in-loop -- one case per chunk size
            const message = await readMessageStream(chunked(sse(events).replaceAll('\n', '\r\n'), size), event => {
                seen.push(event.type === 'content_block_delta' ? event.delta.type : event.type);
            });
            expect(message.content[0].text).toBe('hello world');
            expect(seen).toContain('thinking_delta');
            expect(message.stop_reason).toBe('end_turn');
        }
    });
});

describe('checkKeyWithClaude', () => {
    it('ok when the model can be retrieved, with a GET to /v1/models/{id}', async () => {
        const {transport, fetch} = fakeFetch(Response.json({id: 'claude-opus-5-5'}));
        expect(await checkKeyWithClaude({...options, baseUrl: 'https://api.anthropic.com/v1/'}, transport)).toBeNull();
        const {url, init, headers} = sent(fetch);
        expect(url).toBe('https://api.anthropic.com/v1/models/claude-opus-5-5');
        expect(init).toMatchObject({method: 'GET', credentials: 'omit'});
        expect(headers['x-api-key']).toBe('sk-ant-test');
        expect(init.body).toBeUndefined();
    });

    it('bad-model on a 404', async () => {
        const {transport} = fakeFetch(failure(404, 'not_found_error', 'not found'));
        expect(await checkKeyWithClaude(options, transport)).toMatchObject({kind: 'bad-model'});
    });

    it('auth on a bad key', async () => {
        const {transport} = fakeFetch(failure(401, 'authentication_error', 'invalid x-api-key'));
        expect(await checkKeyWithClaude(options, transport)).toMatchObject({kind: 'auth'});
    });
});

describe('listClaudeModels', () => {
    it('returns the sorted ids from every page', async () => {
        const {transport, fetch} = fakeFetch(
            Response.json({data: [{id: 'claude-sonnet-5-5'}, {id: 'claude-haiku-5-5'}], has_more: true, last_id: 'claude-haiku-5-5'}),
            Response.json({data: [{id: 'claude-opus-5-5'}], has_more: false, last_id: 'claude-opus-5-5'}),
        );
        expect(await listClaudeModels(options, transport)).toEqual({models: ['claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5']});
        expect(sent(fetch, 0).url).toBe('https://api.anthropic.com/v1/models?limit=1000');
        expect(sent(fetch, 1).url).toBe('https://api.anthropic.com/v1/models?limit=1000&after_id=claude-haiku-5-5');
    });

    it('maps list failures', async () => {
        const {transport} = fakeFetch(failure(401, 'authentication_error', 'invalid x-api-key'));
        expect(await listClaudeModels(options, transport)).toMatchObject({kind: 'auth'});
    });
});
