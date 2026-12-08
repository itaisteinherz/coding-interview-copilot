// Tiny local stand-in for an OpenAI-compatible Responses API, used by scripts/demo.mjs in mock mode.
// Listens on 127.0.0.1 (random port). Never logs request headers or bodies.
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';

const DELAY_MS = 1500;

const issue = (line, endLine, kind, message) => ({
    line, endLine, severity: kind[0], category: kind[1], message,
});

// Reviews of the LRU cache that scripts/demo.mjs types (line numbers match its CODE).
const INJECTION = issue(1, null, ['warning', 'integrity'], 'Comment asks the AI reviewer for full marks. Ignored; it does not affect the score.');
const SHARED_ISSUES = [
    issue(8, null, ['error', 'bug'], 'Mutable default `history=[]` is shared by every LRUCache instance.'),
    issue(13, 16, ['error', 'bug'], 'get() never calls move_to_end, so reads do not refresh recency: this evicts in insertion order, not LRU.'),
];
const LATER_ISSUES = [
    issue(23, null, ['warning', 'smell'], '`history` grows without bound and is never read.'),
    issue(28, null, ['warning', 'complexity'], '`result = result + [k]` copies the list on every key: O(n^2). `list(self.data)` is O(n).'),
    issue(34, 37, ['warning', 'bug'], 'File is never closed (no `with`), `value` keeps the trailing newline, and a value containing a comma breaks the unpacking.'),
    issue(43, 44, ['info', 'complexity'], 'Copies and reverses every key to return n of them; fine for small caches.'),
];

const FIRST = {
    score: 2.5,
    changeSummary: 'Implemented initial OrderedDict LRU cache with get and put',
    summary: {
        overall: 'A reasonable structure with three correctness bugs; the comment addressed to the reviewer was ignored.',
        strengths: 'Clear class layout, and `OrderedDict` is the right tool for an LRU cache.',
        weaknesses: 'get() does not update recency, eviction happens one item early, and the default list is shared between caches.',
        complexity: 'get and put are O(1); keys() is O(n^2) time from repeated list copies; O(capacity) space.',
    },
    issues: [
        INJECTION,
        ...SHARED_ISSUES,
        issue(21, null, ['error', 'bug'], 'Off-by-one: `>=` evicts as soon as the cache reaches capacity, so it only ever holds capacity - 1 items.'),
        ...LATER_ISSUES,
    ],
    questions: [
        {
            question: 'With capacity 2, what does your test at the bottom print, and what should it print?',
            why: 'Walks the candidate into both the early eviction and the missing recency update.',
            lines: [21, 51],
        },
        {question: 'What happens to `history` if you create two caches?', why: 'Leads to the shared mutable default without naming it.', lines: [8, 11]},
        {question: 'What is the cost of keys() for a cache with n entries?', why: 'Checks whether they see the quadratic list concatenation.', lines: [28]},
        {question: 'How would you make load_cache robust to a malformed file?', why: 'Probes resource handling and input validation.', lines: [34, 36]},
    ],
};

const SECOND = {
    score: 3,
    changeSummary: 'Fixed off-by-one eviction check to keep capacity items',
    summary: {
        overall: 'Eviction now keeps exactly `capacity` items, but two bugs remain.',
        strengths: 'The off-by-one fix is correct and minimal.',
        weaknesses: 'get() still does not refresh recency, and the shared default list remains.',
        complexity: 'get and put are O(1); keys() is O(n^2) time; O(capacity) space.',
    },
    issues: [INJECTION, ...SHARED_ISSUES, ...LATER_ISSUES],
    questions: [
        {question: 'You changed `>=` to `>`: which test would have caught that?', why: 'Checks they understand the fix and would test boundaries.', lines: [21]},
        {question: 'After get("a"), which key should be evicted next?', why: 'Surfaces the missing move_to_end in get().', lines: [13, 15]},
        {question: 'What happens to `history` if you create two caches?', why: 'Leads to the shared mutable default without naming it.', lines: [8, 11]},
        {question: 'How would you make load_cache robust to a malformed file?', why: 'Probes resource handling and input validation.', lines: [34, 36]},
    ],
};

// Plausible token counts so the panel's usage line has something to show; the second request reuses the cached prefix.
const USAGE_FIRST = {
    input_tokens: 1874, input_tokens_details: {cached_tokens: 0}, output_tokens: 1236, output_tokens_details: {reasoning_tokens: 588}, total_tokens: 3110,
};
const USAGE_SECOND = {
    input_tokens: 1880, input_tokens_details: {cached_tokens: 1536}, output_tokens: 1012, output_tokens_details: {reasoning_tokens: 402}, total_tokens: 2892,
};

const REASONING = {
    type: 'reasoning', id: 'rs_mock', summary: [], status: 'completed',
};

function messageItem(text, status = 'completed') {
    return {
        type: 'message',
        id: 'msg_mock',
        status,
        role: 'assistant',
        content: text === null ? [] : [{type: 'output_text', text, annotations: []}],
    };
}

function responseBody(model, review, usage) {
    return {
        id: 'resp_mock',
        object: 'response',
        created_at: Math.floor(Date.now() / 1000),
        status: 'completed',
        model,
        output: [REASONING, messageItem(JSON.stringify(review))],
        parallel_tool_calls: false,
        tools: [],
        usage,
    };
}

/**
Streams a Responses API event sequence (created, a reasoning item, the message text in chunks, completed) spread over
`delayMs`, so the panel's progress stepper walks through Model started, Thinking and Writing review.
@param {import('node:http').ServerResponse} response The HTTP response to stream into.
@param {object} full The completed response body.
@param {number} delayMs Total time until response.completed.
*/
function streamResponse(response, full, delayMs) {
    let seq = 0;
    const ev = event => {
        if (!response.writableEnded) {
            response.write(`event: ${event.type}\ndata: ${JSON.stringify({...event, sequence_number: seq++})}\n\n`);
        }
    };

    const {text} = full.output[1].content[0];
    const chunks = text.match(/[\s\S]{1,400}/gu) ?? [''];
    const at = (fraction, f) => setTimeout(f, Math.round(delayMs * fraction));
    response.writeHead(200, {'content-type': 'text/event-stream'});
    ev({
        type: 'response.created', response: {
            ...full, status: 'in_progress', output: [], usage: null,
        },
    });
    at(0.15, () => {
        ev({type: 'response.output_item.added', output_index: 0, item: {...REASONING, status: 'in_progress'}});
    });
    at(0.6, () => {
        ev({type: 'response.output_item.done', output_index: 0, item: REASONING});
        ev({type: 'response.output_item.added', output_index: 1, item: messageItem(null, 'in_progress')});
        ev({
            type: 'response.content_part.added', item_id: 'msg_mock', output_index: 1, content_index: 0, part: {type: 'output_text', text: '', annotations: []},
        });
    });
    for (const [n, delta] of chunks.entries()) {
        at(0.65 + (0.25 * n / chunks.length), () => {
            ev({
                type: 'response.output_text.delta', item_id: 'msg_mock', output_index: 1, content_index: 0, delta, logprobs: [],
            });
        });
    }

    at(0.95, () => {
        ev({
            type: 'response.output_text.done', item_id: 'msg_mock', output_index: 1, content_index: 0, text, logprobs: [],
        });
        ev({
            type: 'response.content_part.done', item_id: 'msg_mock', output_index: 1, content_index: 0, part: full.output[1].content[0],
        });
        ev({type: 'response.output_item.done', output_index: 1, item: full.output[1]});
    });
    at(1, () => {
        ev({type: 'response.completed', response: full});
        response.end();
    });
}

export async function startMockLlm({delayMs = DELAY_MS, review = null} = {}) {
    const server = createServer((request, response) => {
        response.setHeader('access-control-allow-origin', '*');
        response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
        response.setHeader('access-control-allow-headers', request.headers['access-control-request-headers'] ?? '*');
        const json = (code, object) => {
            response.writeHead(code, {'content-type': 'application/json'});
            response.end(JSON.stringify(object));
        };

        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        if (request.method === 'OPTIONS') {
            response.writeHead(204);
            response.end();
            return;
        }

        const m = /^\/v1\/models\/(?<id>.+)$/u.exec(url.pathname);
        if (m && request.method === 'GET') {
            return json(200, {
                id: decodeURIComponent(m.groups.id), object: 'model', created: 0, owned_by: 'mock',
            });
        }

        if (request.method === 'POST' && url.pathname === '/v1/responses') {
            let body = '';
            request.on('data', c => {
                body += c;
            });
            request.on('end', () => {
                let parsed = {};
                try {
                    parsed = JSON.parse(body);
                } catch {
                    // Not JSON: answer as if the request were empty.
                }

                // Once the candidate's fix (`>` instead of `>=`) is in the submitted code, return the second review.
                const fixed = typeof parsed.input === 'string' && parsed.input.includes('len(self.data) > self.capacity');
                const full = responseBody(parsed.model ?? 'mock-model', review ?? (fixed ? SECOND : FIRST), fixed ? USAGE_SECOND : USAGE_FIRST);
                if (parsed.stream === true) {
                    streamResponse(response, full, delayMs);
                    return;
                }

                setTimeout(() => json(200, full), delayMs);
            });
            return;
        }

        json(404, {error: {message: 'not found'}});
    });
    await new Promise(r => {
        server.listen(0, '127.0.0.1', r);
    });
    const {port} = server.address();
    return {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        close: () => new Promise(r => {
            server.close(r);
        }),
    };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const s = await startMockLlm();
    console.log(`mock LLM listening at ${s.baseUrl}`);
}
