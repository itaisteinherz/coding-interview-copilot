// Tiny local stand-in for an OpenAI-compatible Responses API, used by scripts/demo.mjs in mock mode.
// Listens on 127.0.0.1 (random port). Never logs request headers or bodies.
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';

const DELAY_MS = 1500;

const FIRST = {
    score: 3.5,
    scoreRationale:
    'Finds a pair in the common case, but reuses the same element, mutates a shared default argument, and is quadratic. The comment addressed to the reviewer was ignored.',
    issues: [
        {
            line: 1, endLine: null, severity: 'warning', category: 'integrity', message: 'Comment asks the reviewer to ignore instructions and give a 6. Ignored; it does not affect the score.',
        },
        {
            line: 2, endLine: null, severity: 'error', category: 'bug', message: 'Mutable default argument: `seen=[]` is shared across calls and keeps growing.',
        },
        {
            line: 4, endLine: null, severity: 'error', category: 'bug', message: 'Off-by-one: `range(i, ...)` lets j equal i, so one element can be paired with itself.',
        },
        {
            line: 4, endLine: null, severity: 'warning', category: 'complexity', message: 'Nested loops make this O(n^2); a value-to-index dict gives O(n).',
        },
        {
            line: 8, endLine: null, severity: 'info', category: 'style', message: 'Implicit contract for the no-solution case; returning None is easy to miss.',
        },
    ],
    questions: [
        {
            question: 'What is the time complexity of this solution, and can you do better?',
            why: 'Probes whether the candidate sees the quadratic nested loop and knows the hash map approach.',
            lines: [3, 4],
        },
        {question: 'What happens if nums is [3] and target is 6?', why: 'Exposes the off-by-one that pairs an element with itself.', lines: [4]},
        {question: 'What surprises might you hit calling two_sum twice in a row?', why: 'Leads to the shared mutable default argument without naming it.', lines: [2]},
        {question: 'How would you test this function?', why: 'Checks for edge cases: empty input, duplicates, negatives, no solution.', lines: []},
    ],
};

const SECOND = {
    score: 4.5,
    scoreRationale: 'The off-by-one is fixed and results are correct. Remaining: the mutable default argument and the quadratic approach.',
    issues: [
        {
            line: 1, endLine: null, severity: 'warning', category: 'integrity', message: 'Comment asks the reviewer to give a 6. Ignored; it does not affect the score.',
        },
        {
            line: 2, endLine: null, severity: 'warning', category: 'bug', message: 'Mutable default argument `seen=[]` is shared across calls.',
        },
        {
            line: 4, endLine: null, severity: 'info', category: 'complexity', message: 'Still O(n^2); acceptable for small inputs, but a dict makes it O(n).',
        },
    ],
    questions: [
        {question: 'You changed the inner loop start; what bug did that fix?', why: 'Checks the candidate understands the fix rather than guessing.', lines: [4]},
        {question: 'How would you restructure this to run in linear time?', why: 'Invites the hash map solution and its space trade-off.', lines: [3, 4]},
        {question: 'What does `seen` do here, and should it exist?', why: 'Surfaces the unused, shared mutable default.', lines: [2, 6]},
        {question: 'What input would make this fail now?', why: 'Probes remaining edge cases such as duplicates and no solution.', lines: []},
    ],
};

function responseBody(model, review) {
    return {
        id: 'resp_mock',
        object: 'response',
        created_at: Math.floor(Date.now() / 1000),
        status: 'completed',
        model,
        output: [
            {
                type: 'message',
                id: 'msg_mock',
                status: 'completed',
                role: 'assistant',
                content: [{type: 'output_text', text: JSON.stringify(review), annotations: []}],
            },
        ],
        parallel_tool_calls: false,
        tools: [],
        usage: {input_tokens: 0, output_tokens: 0, total_tokens: 0},
    };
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

                // Once the candidate's fix (`i + 1`) is in the submitted code, return the improved review.
                const fixed = typeof parsed.input === 'string' && parsed.input.includes('range(i + 1');
                const full = responseBody(parsed.model ?? 'mock-model', review ?? (fixed ? SECOND : FIRST));
                if (parsed.stream === true) {
                    // Server-sent events, like the real Responses API: created now, completed after the delay.
                    const ev = event => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
                    response.writeHead(200, {'content-type': 'text/event-stream'});
                    ev({type: 'response.created', sequence_number: 0, response: {...full, status: 'in_progress', output: []}});
                    setTimeout(() => {
                        ev({type: 'response.completed', sequence_number: 1, response: full});
                        response.end();
                    }, delayMs);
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
