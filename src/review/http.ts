import {noop} from '../shared/noop.js';

/*
What every provider client shares: one fetch with retries, the API's error, and server-sent events.
*/

/**
A failed request: `status` is the HTTP status (absent for a failure inside the stream); `type`, `code`
and `param` are the API's error fields when its body has them.
*/
export class ApiError extends Error {
    constructor(message: string, readonly status?: number, readonly fields: {type?: string; code?: string; param?: string} = {}) {
        super(message);
        this.name = 'ApiError';
    }
}

/**
The connection itself failed (offline, DNS, CORS), so no HTTP status exists.
*/
export class ConnectionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ConnectionError';
    }
}

export type Transport = {
    fetch?: typeof fetch;
    /**
    Waits before a retry; replaced in tests.
    */
    sleep?: (ms: number) => Promise<void>;
};

// Besides every 5xx (Cloudflare's 520-524 included).
const RETRYABLE = new Set([408, 409, 429]);
const MAX_RETRIES = 2;
// Longer waits than this are reported instead: the interviewer is watching the panel.
const MAX_RETRY_WAIT_MS = 10_000;

const sleep = async (ms: number, signal?: AbortSignal) => new Promise<void>(resolve => {
    if (signal?.aborted) {
        resolve();
        return;
    }

    const onAbort = () => {
        clearTimeout(id);
        resolve();
    };

    const id = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, {once: true});
});

/**
Waits before a retry using `transport.sleep` (in tests) or a cancellable timer; throws `ConnectionError` on abort.
*/
export async function wait(ms: number, transport: Transport, signal?: AbortSignal): Promise<void> {
    await (transport.sleep ? transport.sleep(ms) : sleep(ms, signal));
    if (signal?.aborted) {
        throw new ConnectionError('Connection error: request aborted.');
    }
}

function headerNumber(headers: Headers | undefined, name: string): number | undefined {
    const value = headers?.get(name);
    const n = value === null || value === undefined || value.trim() === '' ? NaN : Number(value);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
The wait the server asked for (retry-after-ms, then retry-after in seconds or as an HTTP-date), else
exponential backoff from 0.5 s with up to 25% jitter. Undefined when the server asks for more than MAX_RETRY_WAIT_MS.
*/
export function retryDelay(headers: Headers | undefined, n: number): number | undefined {
    const rawRetryAfter = headers?.get('retry-after')?.trim();
    const seconds = headerNumber(headers, 'retry-after');
    let retryAfterMs = seconds === undefined ? undefined : seconds * 1000;
    if (retryAfterMs === undefined && rawRetryAfter !== undefined && rawRetryAfter !== '' && !/^-?\d/u.test(rawRetryAfter)) {
        const until = Date.parse(rawRetryAfter);
        if (Number.isFinite(until)) {
            retryAfterMs = Math.max(0, until - Date.now());
        }
    }

    const asked = headerNumber(headers, 'retry-after-ms') ?? retryAfterMs;
    if (asked !== undefined) {
        return asked <= MAX_RETRY_WAIT_MS ? asked : undefined;
    }

    return Math.min(500 * (2 ** n), 8000) * (1 - (Math.random() * 0.25));
}

const field = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
The API's error message from a JSON error body ({error: {message, type, code, param}}, as OpenAI,
Anthropic and Together send it), else the raw text; safeMessage later hides an HTML page.
*/
async function errorFrom(response: Response): Promise<ApiError> {
    const text = await response.text().catch(() => '');
    let detail = text === '' ? response.statusText : text;
    let fields = {};
    try {
        const {error} = JSON.parse(text) as {error?: string | {message?: unknown; type?: unknown; code?: unknown; param?: unknown}};
        if (typeof error === 'string') {
            // Ollama and LM Studio: {"error": "model 'x' not found"}
            detail = error;
        } else if (typeof error?.message === 'string') {
            detail = error.message;
            fields = {type: field(error.type), code: field(error.code), param: field(error.param)};
        }
    } catch {}

    return new ApiError(`${response.status} ${detail}`.trim(), response.status, fields);
}

type HttpRequest = {
    url: string;
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
};

function requestHeaders(r: HttpRequest): Record<string, string> {
    return {
        accept: r.body === undefined ? 'application/json' : 'text/event-stream',
        ...(r.body !== undefined && {'content-type': 'application/json'}),
        ...r.headers,
    };
}

function isRetryableResponse(response: Response): boolean {
    const should = response.headers.get('x-should-retry');
    return should === null ? response.status >= 500 || RETRYABLE.has(response.status) : should === 'true';
}

/**
One try: the OK response, or how long to wait before the next try. Throws when no retry is left or allowed.
*/
async function attempt(r: HttpRequest, transport: Transport, n: number): Promise<Response | {wait: number}> {
    let response: Response;
    try {
        // `credentials: 'omit'` keeps the user's provider web cookies off API requests.
        response = await (transport.fetch ?? fetch)(r.url, {
            method: r.method,
            headers: requestHeaders(r),
            body: r.body,
            credentials: 'omit',
            ...(r.signal !== undefined && {signal: r.signal}),
        });
    } catch (error) {
        if ((r.signal?.aborted ?? false) || n >= MAX_RETRIES) {
            throw new ConnectionError(error instanceof Error ? `Connection error: ${error.message}` : 'Connection error.');
        }

        return {wait: retryDelay(undefined, n) ?? 0};
    }

    if (response.ok) {
        return response;
    }

    const delay = isRetryableResponse(response) && n < MAX_RETRIES && !(r.signal?.aborted ?? false)
        ? retryDelay(response.headers, n)
        : undefined;
    if (delay === undefined) {
        throw await errorFrom(response);
    }

    await response.body?.cancel().catch(noop);
    return {wait: delay};
}

/**
One API request with up to MAX_RETRIES retries on rate limits, overload, server errors and dropped
connections (the server's `x-should-retry` header overrides that). Resolves to an OK response, so a
stream that fails midway is not retried.
*/
export async function send(r: HttpRequest, transport: Transport = {}): Promise<Response> {
    for (let n = 0; ; n++) {
        // eslint-disable-next-line no-await-in-loop -- retries are sequential by definition
        const result = await attempt(r, transport, n);
        if (result instanceof Response) {
            return result;
        }

        // eslint-disable-next-line no-await-in-loop -- the wait between two tries
        await wait(result.wait, transport, r.signal);
    }
}

function parseEvent(chunk: string): unknown {
    const data = chunk.split(/\r?\n/u).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /u, '')).join('\n');
    return data === '' || data === '[DONE]' ? undefined : JSON.parse(data) as unknown;
}

/**
Server-sent events from a response body, one parsed `data:` payload per event.

@yields Each event, in order.
*/
export async function * serverEvents<T>(body: ReadableStream<Uint8Array> | null): AsyncGenerator<T> {
    if (!body) {
        throw new ApiError('The response had no body.');
    }

    const decoder = new TextDecoder();
    let buffer = '';
    const drain = function * (isFinal: boolean) {
        const parts = buffer.split(/\r?\n\r?\n/u);
        buffer = isFinal ? '' : parts.pop() ?? '';
        for (const part of parts) {
            const event = parseEvent(part);
            if (event !== undefined) {
                yield event as T;
            }
        }
    };

    // A reader, not `for await`: a ReadableStream is async-iterable only from Chrome 124.
    const reader = body.getReader();
    try {
        for (;;) {
            // eslint-disable-next-line no-await-in-loop -- chunks arrive in order
            const {done, value} = await reader.read();
            if (done) {
                break;
            }

            buffer += decoder.decode(value, {stream: true});
            yield * drain(false);
        }

        buffer += decoder.decode();
        yield * drain(true);
    } finally {
        // A caller that stops early (the reply is complete) drops the rest of the stream.
        await reader.cancel().catch(noop);
    }
}
