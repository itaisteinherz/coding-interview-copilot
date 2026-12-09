import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {providerFor, reviewCode} from '../src/review/client.js';
import {retryDelay, send, type Transport} from '../src/review/http.js';
import {checkKey, isMissingKey, listModels} from '../src/review/models.js';
import {REVIEW_FORMAT, parseReview} from '../src/review/schema.js';
import {buildUserMessage, buildUserParts, systemPrompt} from '../src/review/prompt.js';
import type {ScoreScale} from '../src/shared/score.js';
import type {Review, ReviewError} from '../src/shared/types.js';

const LEGACY_SCALE: ScoreScale = {min: 1, max: 6};

const snap = {
    code: 'def f():\n  pass', language: 'python', versionId: 7, capturedAt: 0,
};
const ctx = {problem: 'P', previousQuestions: ['old'], pack: null};
const options = {
    apiKey: 'sk-test', model: 'gpt-x', baseUrl: 'https://api.example.com/v1', reasoningEffort: 'medium' as const,
    scale: LEGACY_SCALE,
};
const parsed = {
    score: 4.3,
    summary: {
        overall: 'Works, but the helper is never called.',
        strengths: 'Clear names and a simple loop.',
        weaknesses: 'Dead helper function.',
        complexity: 'O(n) time, O(1) space.',
    },
    changeSummary: 'Added placeholder helper function',
    issues: [{
        line: null, endLine: null, severity: 'info', category: 'style', message: 'm',
    }], questions: [{question: 'q', why: 'w', lines: [1]}],
};
const sse = (events: object[]) =>
    new Response(events.map((event: any) => `event: ${event?.type ?? 'message'}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
        status: 200,
        headers: {'content-type': 'text/event-stream'},
    });
const ok = (extra: object = {}) => ({
    status: 'completed', model: 'gpt-x-2026', output: [], output_parsed: parsed, ...extra,
});
const apiError = (status: number, error: object) => Response.json({error}, {status});
const noWait = async () => {};
/**
A fake fetch for POST /responses: `parse` gets the request body (without `stream`) and returns either an HTTP
response or a response body whose `output_parsed` becomes the reply's output text, streamed after `events`.
*/
const mk = (parse: (body: any) => any, events: object[] = []): Transport => ({
    sleep: noWait,
    async fetch(_url, init) {
        const {stream: _stream, ...body} = JSON.parse(init!.body as string);
        const result = await parse(body);
        if (result instanceof Response) {
            return result;
        }

        const {output_parsed: out, output = [], ...rest} = result;
        const text = out === null || out === undefined ? [] : [{type: 'message', content: [{type: 'output_text', text: JSON.stringify(out)}]}];
        const response = {...rest, output: [...output, ...text]};
        return sse([...events, {type: rest.status === 'incomplete' ? 'response.incomplete' : 'response.completed', response}]);
    },
});
const isError = (r: Review | ReviewError): r is ReviewError => 'kind' in r;

describe('reviewCode', () => {
    it('reports phases from stream events', async () => {
        const phases: string[] = [];
        const events = [
            {type: 'response.created'},
            {type: 'response.reasoning_summary_text.delta'},
            {type: 'response.output_text.delta'},
        ];
        await reviewCode(snap, ctx, {
            ...options, onPhase(p) {
                phases.push(p);
            },
        }, mk(async () => ok(), events));
        expect(phases).toEqual(['sending', 'started', 'thinking', 'writing', 'checking']);
    });

    it('reports phases for a text-only stream', async () => {
        const phases: string[] = [];
        const events = [{type: 'response.output_text.delta'}];
        await reviewCode(snap, ctx, {
            ...options, onPhase(p) {
                phases.push(p);
            },
        }, mk(async () => ok(), events));
        expect(phases).toEqual(['sending', 'writing', 'checking']);
    });

    it('sends the exact request and stamps/normalizes the result', async () => {
        const parse = vi.fn().mockResolvedValue(ok());
        const r = (await reviewCode(snap, ctx, options, mk(parse))) as Review;
        expect(parse).toHaveBeenCalledWith({
            model: 'gpt-x',
            instructions: systemPrompt(LEGACY_SCALE),
            input: buildUserMessage(snap, ctx),
            text: {format: REVIEW_FORMAT},
            reasoning: {effort: 'medium'},
            max_output_tokens: 4000,
            store: false,
        });
        expect(r.score).toBe(4.5);
        expect(r.servedBy).toBe('gpt-x-2026');
        expect(r.reviewedVersionId).toBe(7);
        expect(r.reviewedCode).toBe(snap.code);
        expect(typeof r.reviewedAt).toBe('number');
        expect(r.issues).toHaveLength(1);
        expect(r.summary).toEqual(parsed.summary);
    });
    it('normalizes the score on the configured scale, stamps that scale and sends its rubric', async () => {
        const scale = {min: 1, max: 5};
        const parse = vi.fn().mockResolvedValue(ok({output_parsed: {...parsed, score: 3.3}}));
        const r = (await reviewCode(snap, ctx, {...options, scale}, mk(parse))) as Review;
        expect([r.score, r.scale]).toEqual([3.5, scale]);
        expect(parse.mock.calls[0][0].instructions).toBe(systemPrompt(scale));
    });
    it('keeps issue lines inside the reviewed code (models report lines past the end)', async () => {
        // Seen live (GLM-5.3 on a 12-line file): "line 12, endLine 13", "line 13". A range past the end
        // can't be mapped onto the editor, so the issue was never highlighted.
        const issue = (line: number | null, endLine: number | null) => ({
            line, endLine, severity: 'warning', category: 'bug', message: 'm',
        });
        const twelve = {...snap, code: Array.from({length: 12}, (_, i) => `x${i}`).join('\n')};
        const parse = vi.fn().mockResolvedValue(ok({
            output_parsed: {
                ...parsed,
                issues: [issue(12, 13), issue(4, 13), issue(13, null), issue(14, 15), issue(0, 2), issue(5, 3), issue(null, 4), issue(3, 12), issue(7, null)],
            },
        }));
        const r = (await reviewCode(twelve, ctx, options, mk(parse))) as Review;
        expect(r.issues.map(i => [i.line, i.endLine])).toEqual([
            [12, 12], [4, 12], [null, null], [null, null], [null, null], [5, null], [null, null], [3, 12], [7, null],
        ]);
    });
    it('clamps and de-duplicates question lines inside 1..lineCount', async () => {
        const parse = vi.fn().mockResolvedValue(ok({
            output_parsed: {
                ...parsed,
                questions: [{question: 'Why?', why: 'Check', lines: [0, -1, 2, 1, 2, 99]}],
            },
        }));
        const r = (await reviewCode(snap, ctx, options, mk(parse))) as Review;
        expect(r.questions[0].lines).toEqual([1, 2]);
    });
    it('sends the chosen reasoning effort', async () => {
        const parse = vi.fn().mockResolvedValue(ok());
        await reviewCode(snap, ctx, {...options, reasoningEffort: 'low'}, mk(parse));
        expect(parse.mock.calls[0][0].reasoning).toEqual({effort: 'low'});
    });

    it.each([
        ['https://api.openai.com/v1', true],
        ['https://api.together.ai/v1', false],
        ['https://llm.example.org/v1', false],
    ])('prompt_cache_key for %s: %s', async (baseUrl, present) => {
        const parse = vi.fn().mockResolvedValue(ok());
        await reviewCode(snap, ctx, {...options, baseUrl, cacheKey: 'cic-tab-3'}, mk(parse));
        const sent = parse.mock.calls[0][0];
        if (present) {
            expect(sent.prompt_cache_key).toBe('cic-tab-3');
        } else {
            expect(sent).not.toHaveProperty('prompt_cache_key');
        }
    });

    it.each([
        ['gpt-6.2-astra', true],
        ['gpt-6-luna', true],
        ['gpt-5.6-sol', true],
        ['gpt-7', true],
        ['gpt-5.5', false],
        ['gpt-5.5-pro', false],
        ['gpt-5-mini', false],
        ['gpt-5.1', false],
        ['o9-mini', false],
    ])('cache breakpoints on OpenAI for %s: %s', async (model, expected) => {
        const parse = vi.fn().mockResolvedValue(ok());
        await reviewCode(snap, ctx, {...options, baseUrl: 'https://api.openai.com/v1', model}, mk(parse));
        expect(Object.hasOwn(parse.mock.calls[0][0] as object, 'prompt_cache_options')).toBe(expected);
    });

    it.each(['https://api.together.ai/v1', 'http://localhost:11434/v1'])('no cache breakpoints on %s, whatever the model', async baseUrl => {
        const parse = vi.fn().mockResolvedValue(ok());
        await reviewCode(snap, ctx, {...options, baseUrl, model: 'gpt-6.2-astra'}, mk(parse));
        expect(parse.mock.calls[0][0]).not.toHaveProperty('prompt_cache_options');
    });

    it('on GPT-5.6 and later, sends the instructions as a developer message and one explicit breakpoint after the pad\'s part', async () => {
        const parse = vi.fn().mockResolvedValue(ok());
        await reviewCode(snap, ctx, {
            ...options, baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.2-astra', cacheKey: 'cic-tab-3',
        }, mk(parse));
        const sent = parse.mock.calls[0][0];
        const {pad, review} = buildUserParts(snap, ctx);
        expect(sent).not.toHaveProperty('instructions');
        expect(sent.prompt_cache_options).toEqual({mode: 'explicit'});
        expect(sent.input).toEqual([
            {role: 'developer', content: [{type: 'input_text', text: systemPrompt(LEGACY_SCALE)}]},
            {
                role: 'user',
                content: [
                    {type: 'input_text', text: `${pad}\n`, prompt_cache_breakpoint: {mode: 'explicit'}},
                    {type: 'input_text', text: review},
                ],
            },
        ]);
        expect(sent.prompt_cache_key).toBe('cic-tab-3');
    });

    it('retries once without breakpoints when the model rejects the cache fields', async () => {
        const message = 'prompt_cache_options is not supported on this model';
        const parse = vi.fn().mockResolvedValueOnce(apiError(400, {param: 'prompt_cache_options', message})).mockResolvedValue(ok());
        const r = await reviewCode(snap, ctx, {...options, baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.9-new'}, mk(parse));
        expect('kind' in r).toBe(false);
        expect(parse).toHaveBeenCalledTimes(2);
        expect(parse.mock.calls[1][0]).toMatchObject({instructions: systemPrompt(LEGACY_SCALE), input: buildUserMessage(snap, ctx)});
        expect(parse.mock.calls[1][0]).not.toHaveProperty('prompt_cache_options');
    });

    it('after a rejection, later reviews on that model send no cache fields; other models still do', async () => {
        const message = 'prompt_cache_options is not supported on this model';
        const parse = vi.fn().mockResolvedValueOnce(apiError(400, {param: 'prompt_cache_options', message})).mockResolvedValue(ok());
        const on = (model: string) => ({...options, baseUrl: 'https://api.openai.com/v1', model});
        await reviewCode(snap, ctx, on('gpt-6.8-once'), mk(parse));
        await reviewCode(snap, ctx, on('gpt-6.8-once'), mk(parse));
        expect(parse).toHaveBeenCalledTimes(3);
        expect(parse.mock.calls[2][0]).not.toHaveProperty('prompt_cache_options');
        await reviewCode(snap, ctx, on('gpt-6.2-astra'), mk(parse));
        expect(parse.mock.calls[3][0].prompt_cache_options).toEqual({mode: 'explicit'});
    });

    it('does not retry other 400s', async () => {
        const parse = vi.fn(async () => apiError(400, {message: 'bad schema'}));
        await reviewCode(snap, ctx, {...options, baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.2-astra'}, mk(parse));
        expect(parse).toHaveBeenCalledTimes(1);
    });

    it('omits prompt_cache_key when the key is empty or absent', async () => {
        const parse = vi.fn().mockResolvedValue(ok());
        await reviewCode(snap, ctx, {...options, baseUrl: 'https://api.openai.com/v1', cacheKey: ''}, mk(parse));
        await reviewCode(snap, ctx, {...options, baseUrl: 'https://api.openai.com/v1'}, mk(parse));
        expect(parse.mock.calls[0][0]).not.toHaveProperty('prompt_cache_key');
        expect(parse.mock.calls[1][0]).not.toHaveProperty('prompt_cache_key');
    });

    it('maps usage with details, without details, and omits it when absent', async () => {
        const full = (await reviewCode(snap, ctx, options, mk(async () => ok({
            usage: {
                input_tokens: 2310, input_tokens_details: {cached_tokens: 1792}, output_tokens: 3104, output_tokens_details: {reasoning_tokens: 2600},
            },
        })))) as Review;
        expect(full.usage).toEqual({
            input: 2310, cached: 1792, output: 3104, reasoning: 2600,
        });
        const bare = (await reviewCode(snap, ctx, options, mk(async () => ok({usage: {input_tokens: 5, output_tokens: 'x'}})))) as Review;
        expect(bare.usage).toEqual({
            input: 5, cached: 0, output: 0, reasoning: 0,
        });
        const none = (await reviewCode(snap, ctx, options, mk(async () => ok()))) as Review;
        expect(none).not.toHaveProperty('usage');
    });

    it('no-key without a call', async () => {
        const parse = vi.fn();
        expect(await reviewCode(snap, ctx, {...options, apiKey: '  '}, mk(parse))).toMatchObject({kind: 'no-key'});
        expect(parse).not.toHaveBeenCalled();
    });
    it('too-large without a call', async () => {
        const parse = vi.fn();
        const r = await reviewCode({...snap, code: 'x'.repeat(100_001)}, ctx, options, mk(parse));
        expect(r).toMatchObject({kind: 'too-large'});
        expect(parse).not.toHaveBeenCalled();
    });
    it.each([
        ['auth', async () => apiError(401, {message: 'bad key'})],
        ['rate-limit', async () => apiError(429, {message: 'slow'})],
        ['network', async () => {
            throw new TypeError('Failed to fetch');
        }],
        ['network', async () => apiError(500, {message: 'boom'})],
        ['network', async () => apiError(403, {message: 'forbidden'})],
    ])('maps %s errors', async (kind, parse) => {
        expect(await reviewCode(snap, ctx, options, mk(parse))).toMatchObject({kind});
    });
    it('retries a rate limit or server error twice, then reports it', async () => {
        const parse = vi.fn(async () => apiError(503, {message: 'overloaded'}));
        expect(await reviewCode(snap, ctx, options, mk(parse))).toMatchObject({kind: 'network', message: '503 overloaded'});
        expect(parse).toHaveBeenCalledTimes(3);
    });
    it('maps an error event or a failed response inside the stream to network', async () => {
        for (const event of [{type: 'error', message: 'stream broke'}, {type: 'response.failed', response: {error: {message: 'stream broke'}}}]) {
            // eslint-disable-next-line no-await-in-loop -- two cases, in order
            const r = await reviewCode(snap, ctx, options, {sleep: noWait, fetch: async () => sse([{type: 'response.created'}, event])});
            expect(r).toEqual({kind: 'network', message: 'stream broke'});
        }
    });
    it('surfaces an error payload without a type, and skips other untyped events', async () => {
        const r = await reviewCode(snap, ctx, options, {sleep: noWait, fetch: async () => sse([{type: 'response.created'}, {error: {message: 'upstream overloaded'}}])});
        expect(r).toEqual({kind: 'network', message: 'upstream overloaded'});
        const skipped = await reviewCode(snap, ctx, options, mk(async () => ok(), [null as unknown as object, 7 as unknown as object, {}]));
        expect(isError(skipped)).toBe(false);
    });
    it('reads a body that is not async-iterable (Chrome before 124)', async () => {
        const real = mk(async () => ok());
        const r = await reviewCode(snap, ctx, options, {
            sleep: noWait,
            async fetch(url, init) {
                const response = await real.fetch!(url, init);
                const reader = response.body!.getReader();
                // Only getReader(), as a ReadableStream before Chrome 124 offers it (no Symbol.asyncIterator).
                Object.defineProperty(response, 'body', {value: {getReader: () => reader}});
                return response;
            },
        });
        expect(isError(r)).toBe(false);
    });
    it('shows a plain-string error body as the message (Ollama, LM Studio)', async () => {
        const r = await reviewCode(snap, ctx, options, mk(async () => Response.json({error: 'model \'x\' not found'}, {status: 404})));
        expect(r).toMatchObject({kind: 'bad-model', message: '404 model \'x\' not found Check the base URL and the exact model id.'});
    });
    it('retries any 5xx, such as a Cloudflare 520', async () => {
        const parse = vi.fn().mockResolvedValueOnce(new Response('', {status: 520})).mockResolvedValue(ok());
        const r = await reviewCode(snap, ctx, options, mk(parse));
        expect(isError(r)).toBe(false);
        expect(parse).toHaveBeenCalledTimes(2);
    });
    it('parses the last message item whose text is a review (a provider may send a preamble message first)', async () => {
        const out = [
            {type: 'message', content: [{type: 'output_text', text: 'Reviewing the code now.'}]},
            {type: 'message', content: [{type: 'output_text', text: JSON.stringify(parsed)}]},
        ];
        const r = await reviewCode(snap, ctx, options, mk(async () => ok({output: out, output_parsed: null})));
        expect(isError(r)).toBe(false);
    });
    it('remembers a cache-field rejection per origin, whatever the base URL path', async () => {
        const message = 'prompt_cache_options is not supported on this model';
        const parse = vi.fn().mockResolvedValueOnce(apiError(400, {param: 'prompt_cache_options', message})).mockResolvedValue(ok());
        await reviewCode(snap, ctx, {...options, baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.7-path'}, mk(parse));
        await reviewCode(snap, ctx, {...options, baseUrl: 'https://api.openai.com/v1/', model: 'gpt-6.7-path'}, mk(parse));
        expect(parse).toHaveBeenCalledTimes(3);
        expect(parse.mock.calls[2][0]).not.toHaveProperty('prompt_cache_options');
    });
    it('reports a stream that ends before the reply is complete', async () => {
        const r = await reviewCode(snap, ctx, options, {sleep: noWait, fetch: async () => sse([{type: 'response.created'}])});
        expect(r).toMatchObject({kind: 'network'});
    });
    it('refusal wins over parsed output', async () => {
        const out = [{type: 'message', content: [{type: 'refusal', refusal: 'no can do'}]}];
        const r = await reviewCode(snap, ctx, options, mk(async () => ok({output: out})));
        expect(r).toMatchObject({kind: 'refusal', message: 'no can do'});
    });
    it('incomplete', async () => {
        const r = await reviewCode(snap, ctx, options, mk(async () => ok({status: 'incomplete', incomplete_details: {reason: 'max_output_tokens'}, output_parsed: null})));
        expect(r).toMatchObject({kind: 'incomplete'});
        expect(isError(r) && r.message).toContain('max_output_tokens');
    });
    it('bad-output when parsed is null', async () => {
        expect(await reviewCode(snap, ctx, options, mk(async () => ok({output_parsed: null})))).toMatchObject({kind: 'bad-output'});
    });
    describe('degenerate reviews', () => {
        // Seen live on GLM-5.3 with the strict schema (3 of 12 runs): schema-valid but useless output.
        const junk = 'The model returned an incomplete review; try again.';
        const issue = (message: string) => ({
            line: 3, endLine: null, severity: 'warning', category: 'bug', message,
        });
        const question = (q: string) => ({question: q, why: 'Checks understanding.', lines: [3]});
        const run = async (p: object) => reviewCode(snap, ctx, options, mk(async () => ok({output_parsed: {...parsed, ...p}})));

        it.each([
            ['an ellipsis overall', {summary: {...parsed.summary, overall: '...'}}],
            ['a unicode ellipsis overall', {summary: {...parsed.summary, overall: ' … '}}],
            ['an empty overall', {summary: {...parsed.summary, overall: ''}}],
            ['a too-short overall', {summary: {...parsed.summary, overall: 'Good.'}}],
            ['an overall that is mostly dots', {summary: {...parsed.summary, overall: 'Ok........................'}}],
            ['an ellipsis strengths', {summary: {...parsed.summary, strengths: '...'}}],
            ['an empty weaknesses summary', {summary: {...parsed.summary, weaknesses: ' '}}],
            ['the issue list dumped into the summary as JSON', {summary: {...parsed.summary, weaknesses: '[{"line":1,"category":"smell","note":"Cryptic names."}]'}}],
            ['a JSON object in the summary', {summary: {...parsed.summary, overall: '{"verdict": "Correct but cryptic code."}'}}],
            ['an ellipsis complexity', {summary: {...parsed.summary, complexity: '…'}}],
            ['an empty issue message', {issues: [issue('Off-by-one in the loop bound.'), issue('  ')]}],
            ['an ellipsis issue message', {issues: [issue('...')]}],
            ['an ellipsis question', {questions: [question('What is the complexity?'), question('...?')]}],
            ['a unicode ellipsis question', {questions: [question('…?')]}],
            ['an empty question', {questions: [question('')]}],
        ])('rejects %s as bad-output', async (_name, p) => {
            expect(await run(p)).toEqual({kind: 'bad-output', message: junk});
        });

        it.each([
            ['a realistic review', {}],
            ['an issue message with "..." mid-sentence', {issues: [issue('The loop `for i in range(len(nums))...` re-sorts on every pass; sort once.')]}],
            ['a message that trails off with "..."', {issues: [issue('Dead code at line 12...')]}],
            ['an overall with an ellipsis inside', {summary: {...parsed.summary, overall: 'Correct heap approach... but the counting step is O(n^2).'}}],
            ['a terse "None yet." strengths and "None." issues', {summary: {...parsed.summary, strengths: 'None yet.', weaknesses: 'None.'}}],
            ['a summary point in brackets', {summary: {...parsed.summary, weaknesses: '[Draft] Missing the k > n case.'}}],
            ['a short complexity', {summary: {...parsed.summary, complexity: 'O(n)'}}],
            ['a short but real question', {questions: [question('Why a heap?')]}],
            ['no issues and no questions', {issues: [], questions: []}],
        ])('accepts %s', async (_name, p) => {
            expect(isError(await run(p))).toBe(false);
        });

        it('normalizes changeSummary to a trimmed single line and falls back to summary.overall when degenerate', async () => {
            const clean = await run({changeSummary: '  Added   sliding\n  window\tguard  '}) as Review;
            expect(isError(clean)).toBe(false);
            expect(clean.changeSummary).toBe('Added sliding window guard');

            for (const bad of ['', ' \t ', '...', '["a"]']) {
                // eslint-disable-next-line no-await-in-loop -- sequential assertions per degenerate input
                const result = await run({changeSummary: bad}) as Review;
                expect(isError(result)).toBe(false);
                expect(result.changeSummary).toBe(parsed.summary.overall);
            }
        });
    });
    it('bad-output when the reply text is not JSON', async () => {
        const out = [{type: 'message', content: [{type: 'output_text', text: '{"score": 4'}]}];
        expect(await reviewCode(snap, ctx, options, mk(async () => ok({output: out, output_parsed: null})))).toMatchObject({kind: 'bad-output'});
    });

    it('sends requests to the configured baseUrl', async () => {
        const urls: string[] = [];
        const orig = fetch;
        globalThis.fetch = (async (u: any) => {
            urls.push(String(u instanceof Request ? u.url : u));
            return new Response('{}', {status: 400});
        }) as any;
        try {
            await reviewCode(snap, ctx, {...options, baseUrl: 'https://api.together.ai/v1'});
        } finally {
            globalThis.fetch = orig;
        }

        expect(urls[0]).toMatch(/^https:\/\/api\.together\.ai\/v1\/responses/u);
    });
    it('really streams: parses structured output from SSE events end to end', async () => {
        const orig = fetch;
        let body: any;
        globalThis.fetch = (async (_u: any, init: any) => {
            body = JSON.parse(init.body);
            const response = {
                id: 'r1', object: 'response', created_at: 0, status: 'completed', model: 'm-served', parallel_tool_calls: false, tools: [],
                output: [{
                    type: 'message', id: 'm1', status: 'completed', role: 'assistant', content: [{type: 'output_text', text: JSON.stringify(parsed), annotations: []}],
                }],
            };
            return sse([
                {type: 'response.created', sequence_number: 0, response: {...response, status: 'in_progress', output: []}},
                {type: 'response.completed', sequence_number: 1, response},
            ]);
        }) as any;
        try {
            const r = (await reviewCode(snap, ctx, options)) as Review;
            expect(body.stream).toBe(true);
            expect(r.servedBy).toBe('m-served');
            expect(r.score).toBe(4.5);
        } finally {
            globalThis.fetch = orig;
        }
    });
    it('no-key message is provider neutral', async () => {
        const r = (await reviewCode(snap, ctx, {...options, apiKey: ''}, mk(vi.fn()))) as ReviewError;
        expect(r.message).toBe('No API key set. Add one in the extension options.');
    });
});

describe('checkKey', () => {
    const models = (retrieve: () => Promise<Response>, list: () => unknown = async () => ({object: 'list', data: []})): Transport => ({
        sleep: noWait,
        fetch: async url => ((url as string).endsWith('/models') ? Response.json(await list()) : retrieve()),
    });
    const nf = () => new Response('no such route', {status: 404});
    it('ok when retrieve works', async () => {
        expect(await checkKey(options, models(async () => Response.json({id: 'gpt-x'})))).toBeNull();
    });
    it('maps auth, forbidden, and rate-limit errors without falling back to list', async () => {
        for (const [status, kind] of [[401, 'auth'], [403, 'network'], [429, 'rate-limit']] as const) {
            const list = vi.fn();
            // eslint-disable-next-line no-await-in-loop -- three cases, in order
            const r = await checkKey(options, models(async () => apiError(status, {message: 'nope'}), list));
            expect(r).toMatchObject({kind});
            expect(list).not.toHaveBeenCalled();
        }
    });
    it('falls back to list and finds the model', async () => {
        expect(await checkKey(options, models(async () => nf(), async () => ({object: 'list', data: [{id: 'gpt-x'}]})))).toBeNull();
    });
    it('reports bad-model when the model is not listed', async () => {
        expect(await checkKey(options, models(async () => nf(), async () => [{id: 'other'}]))).toMatchObject({kind: 'bad-model', message: 'Model "gpt-x" isn\'t offered by this provider.'});
    });
    it('no-key', async () => {
        expect(await checkKey({...options, apiKey: ''}, models(async () => Response.json({})))).toMatchObject({kind: 'no-key'});
    });
});

describe('provider error pages', () => {
    // Together answers unknown routes and model ids with its website's HTML 404 page, which embeds the
    // signed-in user's web session. None of that may reach the UI.
    const htmlPage = '<!DOCTYPE html><html><head><title>Together</title></head><body>'
        + '{"session":{"user":{"email":"someone@example.com"},"sessionToken":"ses_SECRET"}}'
        + `<p>Page not found</p>${'x'.repeat(5000)}</body></html>`;
    const stubFetch = (handler: (url: string, init: RequestInit) => Response) => {
        const orig = fetch;
        const calls: Array<{url: string; init: RequestInit}> = [];
        globalThis.fetch = (async (u: any, init: any) => {
            const url = String(u);
            calls.push({url, init});
            return handler(url, init);
        }) as any;
        return {
            calls, restore() {
                globalThis.fetch = orig;
            },
        };
    };

    const together = {...options, baseUrl: 'https://api.together.ai/v1', model: 'DeepSeek-V4.1-Flash'};
    // Together's real shape: a bare JSON array (OpenAI wraps the list in {object: 'list', data}).
    const listBody = [{id: 'deepseek-ai/DeepSeek-V4.1-Flash', type: 'chat'}, {id: 'zai-org/GLM-5.3', type: 'chat'}];
    const togetherLike = (url: string) => (url.endsWith('/models')
        ? Response.json(listBody)
        : new Response(htmlPage, {status: 404, headers: {'content-type': 'text/html; charset=utf-8'}}));

    it('checkKey reports an unknown model as bad-model and suggests the full id', async () => {
        const f = stubFetch(togetherLike);
        try {
            const r = await checkKey(together);
            expect(r?.kind).toBe('bad-model');
            expect(r?.message).toContain('DeepSeek-V4.1-Flash');
            expect(r?.message).toContain('deepseek-ai/DeepSeek-V4.1-Flash');
            expect(r?.message).not.toContain('<');
        } finally {
            f.restore();
        }
    });

    it('checkKey accepts the full model id via the list fallback', async () => {
        const f = stubFetch(togetherLike);
        try {
            expect(await checkKey({...together, model: 'deepseek-ai/DeepSeek-V4.1-Flash'})).toBeNull();
        } finally {
            f.restore();
        }
    });

    it('reviewCode never surfaces an HTML error page', async () => {
        const f = stubFetch(togetherLike);
        try {
            const r = (await reviewCode(snap, ctx, together)) as ReviewError;
            expect(r.kind).toBe('bad-model');
            expect(f.calls).toHaveLength(1); // Together's HTML 404 page means an unknown model: no retry.
            expect(r.message).toContain('404');
            expect(r.message).not.toMatch(/<|ses_SECRET|someone@example\.com/u);
            expect(r.message.length).toBeLessThan(300);
        } finally {
            f.restore();
        }
    });

    it('reviewCode tells the user to change the reasoning effort when the model rejects it', async () => {
        // Together's real answer for DeepSeek-V4.1-Flash with effort "medium".
        const detail = 'Failed to apply chat template: DeepSeek V4.1 reasoning_effort must be low, high, xhigh, max, or an integer within [1, 100]; got "medium"';
        const f = stubFetch(() => Response.json({
            error: {
                message: detail, type: 'invalid_request_error', param: null, code: null,
            },
        }, {status: 400}));
        try {
            const r = (await reviewCode(snap, ctx, {...together, model: 'deepseek-ai/DeepSeek-V4.1-Flash'})) as ReviewError;
            expect(r.kind).toBe('bad-model');
            expect(r.message).toMatch(/^The model rejected the reasoning effort setting\. Pick another reasoning effort in the extension options\./u);
            expect(r.message).toContain('got "medium"');
        } finally {
            f.restore();
        }
    });

    it('reviewCode keeps other 400 errors generic', async () => {
        const f = stubFetch(() => Response.json({error: {message: 'Input is too long for this model', type: 'invalid_request_error'}}, {status: 400}));
        try {
            const r = (await reviewCode(snap, ctx, together)) as ReviewError;
            expect(r).toEqual({kind: 'network', message: '400 Input is too long for this model'});
        } finally {
            f.restore();
        }
    });

    describe('bare 404 from /responses', () => {
        // Together intermittently answers a valid model with this (about 1 call in 8); a moment later it works.
        const bare404 = () => new Response('Not Found (POST /v1/responses)', {status: 404, headers: {'content-type': 'text/plain'}});
        const completed = () => {
            const response = {
                id: 'r1', object: 'response', created_at: 0, status: 'completed', model: 'm-served', parallel_tool_calls: false, tools: [],
                output: [{
                    type: 'message', id: 'm1', status: 'completed', role: 'assistant', content: [{type: 'output_text', text: JSON.stringify(parsed), annotations: []}],
                }],
            };
            return sse([
                {type: 'response.created', sequence_number: 0, response: {...response, status: 'in_progress', output: []}},
                {type: 'response.completed', sequence_number: 1, response},
            ]);
        };

        it('retries once after a short pause and succeeds', async () => {
            let n = 0;
            const fetchMock = vi.fn(async () => (++n === 1 ? bare404() : completed()));
            const delays: number[] = [];
            const r = await reviewCode(snap, ctx, together, {
                fetch: fetchMock,
                async sleep(ms) {
                    delays.push(ms);
                },
            });
            expect(isError(r)).toBe(false);
            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(delays).toEqual([500]);
        });

        it('maps a repeated 404 to bad-model after one retry', async () => {
            const fetchMock = vi.fn(async () => bare404());
            const delays: number[] = [];
            const r = (await reviewCode(snap, ctx, together, {
                fetch: fetchMock,
                async sleep(ms) {
                    delays.push(ms);
                },
            })) as ReviewError;
            expect(r.kind).toBe('bad-model');
            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(delays).toEqual([500]);
        });

        it('does not retry it on OpenAI, where a 404 is a real one', async () => {
            const f = stubFetch(bare404);
            try {
                expect(await reviewCode(snap, ctx, {...together, baseUrl: 'https://api.openai.com/v1'})).toMatchObject({kind: 'bad-model'});
                expect(f.calls).toHaveLength(1);
            } finally {
                f.restore();
            }
        });

        it('does not retry a model-not-found answer', async () => {
            const f = stubFetch(() => Response.json({error: {message: 'Unable to access model nope/nope.', type: 'invalid_request_error', code: 'model_not_found'}}, {status: 404}));
            try {
                expect(await reviewCode(snap, ctx, together)).toMatchObject({kind: 'bad-model'});
                expect(f.calls).toHaveLength(1);
            } finally {
                f.restore();
            }
        });

        it('reports abort during the 404 retry wait as network instead of the stale 404', async () => {
            const controller = new AbortController();
            const fetchMock = vi.fn(async () => bare404());
            const r = await reviewCode(snap, ctx, {...together, signal: controller.signal}, {
                fetch: fetchMock,
                async sleep() {
                    controller.abort();
                },
            }) as ReviewError;
            expect(r.kind).toBe('network');
            expect(r.message).toMatch(/aborted/u);
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });
    });

    it('never sends browser cookies to the provider', async () => {
        const f = stubFetch(togetherLike);
        try {
            await checkKey(together);
            await reviewCode(snap, ctx, together);
            expect(f.calls.length).toBeGreaterThan(0);
            for (const c of f.calls) {
                expect(c.init.credentials).toBe('omit');
            }
        } finally {
            f.restore();
        }
    });
});

describe('listModels', () => {
    const lister = (items: object[]): Transport => ({fetch: async () => Response.json(items)});

    it('keeps only text-generation models when the provider labels types (Together)', async () => {
        const r = await listModels(options, lister([
            {id: 'zai-org/GLM-5.3', type: 'chat'},
            {id: 'deepseek-ai/DeepSeek-V4.1-Flash', type: 'chat'},
            {id: 'some/base-model', type: 'language'},
            {id: 'BAAI/bge-large', type: 'embedding'},
            {id: 'black-forest-labs/FLUX', type: 'image'},
            {id: 'Salesforce/rerank', type: 'rerank'},
        ]));
        expect(r).toEqual({models: ['deepseek-ai/DeepSeek-V4.1-Flash', 'some/base-model', 'zai-org/GLM-5.3']});
    });

    it('drops obvious non-text models by id when types are absent (OpenAI)', async () => {
        const r = await listModels(options, lister([
            {id: 'gpt-6.2-astra'},
            {id: 'text-embedding-3-large'},
            {id: 'whisper-1'},
            {id: 'tts-1-hd'},
            {id: 'dall-e-3'},
            {id: 'gpt-image-2'},
            {id: 'omni-moderation-latest'},
            {id: 'gpt-6-realtime'},
            {id: 'gpt-6-transcribe'},
            {id: 'o5-mini'},
        ]));
        expect(r).toEqual({models: ['gpt-6.2-astra', 'o5-mini']});
    });

    it('de-duplicates and sorts', async () => {
        const r = await listModels(options, lister([{id: 'b'}, {id: 'a'}, {id: 'b'}]));
        expect(r).toEqual({models: ['a', 'b']});
    });

    it('needs a key', async () => {
        expect(await listModels({...options, apiKey: ' '}, lister([]))).toMatchObject({kind: 'no-key'});
    });

    it('maps list failures', async () => {
        const failing: Transport = {fetch: async () => apiError(401, {message: 'bad key'})};
        expect(await listModels(options, failing)).toMatchObject({kind: 'auth'});
    });
});

describe('model list shapes (stubbed global fetch)', () => {
    const run = async (body: unknown) => {
        const orig = fetch;
        globalThis.fetch = (async () => Response.json(body));
        try {
            return await listModels(options);
        } finally {
            globalThis.fetch = orig;
        }
    };

    it('reads a bare array (Together)', async () => {
        expect(await run([{id: 'x/a', type: 'chat'}])).toEqual({models: ['x/a']});
    });
    it('reads {data: [...]} (OpenAI)', async () => {
        expect(await run({object: 'list', data: [{id: 'gpt-a'}]})).toEqual({models: ['gpt-a']});
    });
    it('treats anything else as an empty list', async () => {
        expect(await run({unexpected: true})).toEqual({models: []});
    });
});

const parseJson = (v: object) => parseReview(JSON.stringify(v));

describe('parseReview issues', () => {
    const withIssue = (issue: object) => ({
        score: 1, summary: {
            overall: 'o', strengths: 's', weaknesses: 'w', complexity: 'c',
        }, changeSummary: 'Added helper', issues: [issue], questions: [],
    });
    const base = {severity: 'info', category: 'style', message: 'm'};
    it('accepts endLine null and an int', () => {
        expect(parseJson(withIssue({...base, line: 2, endLine: null}))).toBeDefined();
        expect(parseJson(withIssue({...base, line: 2, endLine: 4}))).toBeDefined();
    });
    it('requires the endLine key and rejects invalid issue fields', () => {
        expect(parseJson(withIssue({...base, line: 2}))).toBeUndefined();
        expect(parseJson(withIssue({...base, line: 1.5, endLine: null}))).toBeUndefined();
        expect(parseJson(withIssue({...base, line: 2, endLine: 2.5}))).toBeUndefined();
        expect(parseJson(withIssue({
            ...base, line: 2, endLine: null, severity: 'critical',
        }))).toBeUndefined();
        expect(parseJson(withIssue({
            ...base, line: 2, endLine: null, category: 'other',
        }))).toBeUndefined();
    });
});

describe('parseReview summary and validation', () => {
    const summary = {
        overall: 'o', strengths: 's', weaknesses: 'w', complexity: 'c',
    };
    const review = (extra: object) => ({
        score: 1, issues: [], changeSummary: 'Added helper', questions: [], ...extra,
    });
    it('requires the four labelled summary points (weaknesses, not "issues": GLM-5.3-Flash confused that with the issues array)', () => {
        expect(parseJson(review({summary}))).toBeDefined();
        expect(parseJson(review({summary: {...summary, complexity: undefined}}))).toBeUndefined();
    });
    it('rejects malformed JSON, non-objects, non-string changeSummary, and invalid question lines', () => {
        expect(parseReview('not json')).toBeUndefined();
        expect(parseReview('[]')).toBeUndefined();
        expect(parseJson(review({summary, score: 'high'}))).toBeUndefined();
        expect(parseJson(review({summary, changeSummary: 42}))).toBeUndefined();
        expect(parseJson(review({summary, questions: [{question: 'q', why: 'w', lines: [1.5]}]}))).toBeUndefined();
        expect(parseJson(review({summary, questions: [{question: 'q', why: 'w', lines: ['1']}]}))).toBeUndefined();
    });
    it('is strict JSON schema: every summary key required and no additional properties', () => {
        const schema = REVIEW_FORMAT.schema as any;
        expect(schema.required).toEqual(['score', 'issues', 'summary', 'changeSummary', 'questions']);
        expect(schema.additionalProperties).toBe(false);
        const s = schema.properties.summary;
        expect(s.type).toBe('object');
        expect(s.required).toEqual(['overall', 'strengths', 'weaknesses', 'complexity']);
        expect(s.additionalProperties).toBe(false);
        expect(REVIEW_FORMAT.strict).toBe(true);
    });
});

describe('provider dispatch', () => {
    const capture = (response: () => Response) => {
        const orig = fetch;
        const calls: Array<{url: string; headers: Headers}> = [];
        globalThis.fetch = (async (u: any, init: any) => {
            calls.push({url: String(u instanceof Request ? u.url : u), headers: new Headers(init?.headers)});
            return response();
        }) as any;
        return {
            calls, restore() {
                globalThis.fetch = orig;
            },
        };
    };

    const local = {
        ...options, apiKey: '', baseUrl: 'http://localhost:11434/v1', model: 'qwen3',
    };

    it('reviews with a local provider without a key, using a placeholder key', async () => {
        const f = capture(() => new Response('{}', {status: 400}));
        try {
            const r = await reviewCode(snap, ctx, local);
            expect(isError(r) && r.kind).not.toBe('no-key');
        } finally {
            f.restore();
        }

        expect(f.calls[0].url).toMatch(/^http:\/\/localhost:11434\/v1\/responses/u);
        expect(f.calls[0].headers.get('authorization')).toBe('Bearer local');
    });

    it('checks and lists models of a local provider without a key', async () => {
        const f = capture(() => Response.json({object: 'list', data: [{id: 'qwen3'}]}));
        try {
            expect(await checkKey(local)).toBeNull();
            expect(await listModels(local)).toEqual({models: ['qwen3']});
        } finally {
            f.restore();
        }

        expect(f.calls.every(c => c.headers.get('authorization') === 'Bearer local')).toBe(true);
    });

    it('sends Anthropic base URLs to the Claude Messages API', async () => {
        const f = capture(() => new Response('{}', {status: 400}));
        try {
            await reviewCode(snap, ctx, {
                ...options, apiKey: 'sk-ant-test', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5',
            });
        } finally {
            f.restore();
        }

        expect(f.calls[0].url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages/u);
        expect(f.calls[0].headers.get('x-api-key')).toBe('sk-ant-test');
        expect(f.calls[0].headers.get('authorization')).toBeNull();
        expect(f.calls[0].headers.get('anthropic-beta')).toBe('server-side-fallback-2026-07-01');
    });

    it('picks the provider by origin; local servers need no key', () => {
        expect(providerFor('https://api.anthropic.com/v1')).toBe(providerFor('https://api.anthropic.com'));
        expect(providerFor('https://api.anthropic.com')).not.toBe(providerFor('https://api.anthropic.com.example.com'));
        expect(providerFor('https://api.openai.com/v1')).not.toBe(providerFor('https://api.together.ai/v1'));
        expect(providerFor('https://api.together.ai/v1')).toBe(providerFor('https://llm.example.org/v1'));
        expect([providerFor('http://localhost:11434/v1').needsKey, providerFor('https://api.together.ai/v1').needsKey]).toEqual([false, true]);
        expect(isMissingKey({apiKey: ' ', baseUrl: 'http://127.0.0.1:1234/v1'})).toBe(false);
        expect(isMissingKey({apiKey: ' ', baseUrl: 'https://api.openai.com/v1'})).toBe(true);
    });

    it('still needs a key for Anthropic', async () => {
        expect(await reviewCode(snap, ctx, {...options, apiKey: '', baseUrl: 'https://api.anthropic.com'})).toMatchObject({kind: 'no-key'});
        expect(await checkKey({...options, apiKey: '', baseUrl: 'https://api.anthropic.com'})).toMatchObject({kind: 'no-key'});
    });
});

describe('http retryDelay and AbortSignal', () => {
    it('parses HTTP-date Retry-After and ignores negative numeric values', () => {
        const soon = new Date(Date.now() + 3000).toUTCString();
        const delay = retryDelay(new Headers({'retry-after': soon}), 0);
        expect(delay).toBeGreaterThanOrEqual(1500);
        expect(delay).toBeLessThanOrEqual(4000);
        const far = new Date(Date.now() + 60_000).toUTCString();
        expect(retryDelay(new Headers({'retry-after': far}), 0)).toBeUndefined();
        const negative = retryDelay(new Headers({'retry-after': '-5'}), 0);
        expect(negative).toBeGreaterThanOrEqual(375);
        expect(negative).toBeLessThanOrEqual(500);
    });

    it('aborts promptly while waiting to retry', async () => {
        vi.useFakeTimers();
        try {
            const controller = new AbortController();
            const fetchMock = vi.fn(async () => new Response('slow', {status: 429, headers: {'retry-after': '9'}}));
            const pending = send({
                url: 'https://api.example.com/v1/responses', method: 'POST', headers: {}, body: '{}', signal: controller.signal,
            }, {fetch: fetchMock});
            const settled = expect(pending).rejects.toThrow(/aborted/u);
            setTimeout(() => {
                controller.abort();
            }, 25);
            await vi.advanceTimersByTimeAsync(25);
            await settled;
            expect(fetchMock).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });
});
