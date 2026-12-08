import type {z} from 'zod';
import type {ReasoningEffort} from '../settings.js';
import {normalizeScore, type ScoreScale} from '../shared/score.js';
import type {
    Issue,
    Phase,
    Question,
    Review,
    ReviewSummary,
    Snapshot,
    Usage,
} from '../shared/types.js';
import {ApiError, ConnectionError} from './http.js';
import type {reviewSchema} from './schema.js';

/**
What the OpenAI-compatible and Claude clients share: error type, limits, and turning parsed output into a Review.
*/
export type ReviewError = {
    kind: 'no-key' | 'auth' | 'rate-limit' | 'network' | 'bad-model' | 'refusal' | 'incomplete' | 'bad-output' | 'too-large';
    message: string;
};

export type Connection = {apiKey: string; baseUrl: string};
export type ReviewOptions = Connection & {
    model: string; reasoningEffort: ReasoningEffort; scale: ScoreScale; cacheKey?: string; onPhase?: (p: Phase) => void; signal?: AbortSignal;
};

export const MAX_CODE_CHARS = 100_000;
const MAX_MESSAGE_CHARS = 200;

/**
 Error text shown in the UI. Some providers (Together) answer unknown routes with their website's
 HTML page, which can embed the signed-in user's web session, so HTML is never passed through.
 */
export function safeMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    if (/<!doctype html|<html[\s>]/iu.test(message)) {
        const status = (error as {status?: unknown} | null)?.status;
        return `${typeof status === 'number' ? `${status} ` : ''}The provider returned a web page instead of an API response.`;
    }

    return message.length > MAX_MESSAGE_CHARS ? `${message.slice(0, MAX_MESSAGE_CHARS)}…` : message;
}

/**
A failed request as the panel shows it. Any API failure without a better fit (400, 403, 5xx, a failure
inside the stream) is reported as "network" with its message: the panel only needs a readable one-liner.
*/
export function mapApiError(error: unknown): ReviewError {
    const message = safeMessage(error);
    if (error instanceof ConnectionError) {
        return {kind: 'network', message};
    }

    if (!(error instanceof ApiError)) {
        // The reply could not be read as a review.
        return {kind: 'bad-output', message};
    }

    if (error.status === 401 || error.fields.type === 'authentication_error') {
        return {kind: 'auth', message};
    }

    if (error.status === 429 || error.fields.type === 'rate_limit_error') {
        return {kind: 'rate-limit', message};
    }

    if (error.status === 404) {
        return {kind: 'bad-model', message: `${message} Check the base URL and the exact model id.`};
    }

    // Some models only take some effort values (DeepSeek-V4.1-Flash on Together rejects "medium"
    // with a 400); the provider's text says which values work, so it is kept after the advice.
    // eslint-disable-next-line unicorn/prefer-ternary -- one `if` per error class reads clearer than a nested ternary
    if (error.status === 400 && /reasoning[\s._]?effort/iu.test(message)) {
        return {kind: 'bad-model', message: `The model rejected the reasoning effort setting. Pick another reasoning effort in the extension options. (${message})`};
    }

    return {kind: 'network', message};
}

export const refusalError = (explanation?: string): ReviewError => ({kind: 'refusal', message: explanation ?? 'The model declined to review this code.'});
export const cutOffError = (reason: string): ReviewError => ({kind: 'incomplete', message: `The model's response was cut off (${reason}).`});

/**
 Keeps issue lines inside the reviewed code (1..lineCount). Models sometimes report lines past the end
 (e.g. endLine 13 on a 12-line file), and such a range can't be mapped onto the editor, so it was never
 highlighted. An endLine past the end is clamped to the last line; a start line outside the code drops
 the line (the issue stays, as a general one); an endLine before the start line is dropped.
 */
export function clampIssueLines(issues: Issue[], lineCount: number): Issue[] {
    return issues.map(i => {
        if (i.line === null || !Number.isSafeInteger(i.line) || i.line < 1 || i.line > lineCount) {
            return {...i, line: null, endLine: null};
        }

        const endLine = i.endLine === null || i.endLine < i.line ? null : Math.min(i.endLine, lineCount);
        return {...i, endLine};
    });
}

const MIN_OVERALL_CHARS = 15;
const hasNoWords = (t: string): boolean => !/[\p{Letter}\p{Number}]/u.test(t);
// Seen live on GLM-5.3-Flash: the issue list serialized into a summary point.
const isJsonLike = (t: string): boolean => /^\s*[[{]\s*["[{]/u.test(t);

/**
 Spots schema-valid but useless output, seen live on GLM-5.3 with the strict schema (3 of 12 runs):
 a summary of "...", questions of "...?", an issue list written as JSON into a summary point. Deliberately narrow so a real review is never rejected:
 a text only counts as junk when it has no letters or digits at all; the overall point must also be at
 least a short sentence and not mostly dots. The other points may be terse ("None yet.", "O(n)").
 */
export function isDegenerate(p: {summary: ReviewSummary; issues: Array<{message: string}>; questions: Array<{question: string}>}): boolean {
    const overall = p.summary.overall.trim();
    const dots = overall.replaceAll(/[^.…]/gu, '').length;
    return overall.length < MIN_OVERALL_CHARS
        || dots * 2 >= overall.replaceAll(/\s/gu, '').length
        || Object.values(p.summary).some(t => hasNoWords(t) || isJsonLike(t))
        || p.issues.some(i => hasNoWords(i.message))
        || p.questions.some(q => hasNoWords(q.question));
}

/**
Keeps question line references inside `1..lineCount`, de-duplicated and sorted, so chips and exports never point
past the end of the file or at invalid line numbers.
*/
export function clampQuestionLines(questions: Question[], lineCount: number): Question[] {
    return questions.map(q => ({
        ...q,
        lines: [...new Set(q.lines.filter(n => Number.isSafeInteger(n) && n >= 1 && n <= lineCount))].sort((a, b) => a - b),
    }));
}

/**
The Review for schema-valid output, or bad-output when there is none or it is degenerate. The score is normalized on `scale`,
which the review keeps, so it still reads right after the configured range changes.
*/
export function buildReview(
    s: Snapshot,
    p: z.infer<typeof reviewSchema> | undefined,
    {servedBy, usage, scale}: {servedBy: string; usage: Usage | undefined; scale: ScoreScale},
): Review | ReviewError {
    if (!p) {
        return {kind: 'bad-output', message: 'The model returned no structured review.'};
    }

    if (isDegenerate(p)) {
        return {kind: 'bad-output', message: 'The model returned an incomplete review; try again.'};
    }

    const lines = s.code.split('\n').length;
    const cs = p.changeSummary.replaceAll(/\s+/gu, ' ').trim();
    const changeSummary = cs === '' || hasNoWords(cs) || isJsonLike(cs) ? p.summary.overall.trim() : cs;
    return {
        score: normalizeScore(p.score, scale),
        scale,
        summary: p.summary,
        changeSummary,
        issues: clampIssueLines(p.issues, lines),
        questions: clampQuestionLines(p.questions, lines),
        reviewedCode: s.code,
        reviewedVersionId: s.versionId,
        reviewedAt: Date.now(),
        servedBy,
        ...(usage && {usage}),
    };
}
