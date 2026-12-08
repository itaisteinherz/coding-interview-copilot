import {z} from 'zod';
import type {
    Issue,
    Question,
    Review,
    ReviewSummary,
} from '../shared/types.js';

// Strict structured-output rules: every field required, nullable (not optional),
// no min/max (score range is enforced afterwards by normalizeScore).
const issueSchema = z.object({
    line: z.number().int().nullable(),
    endLine: z.number().int().nullable(),
    severity: z.enum(['error', 'warning', 'info']),
    category: z.enum(['syntax', 'bug', 'smell', 'complexity', 'style', 'integrity']),
    message: z.string(),
});
const questionSchema = z.object({
    question: z.string(),
    why: z.string(),
    lines: z.array(z.number().int()),
});

const summarySchema = z.object({
    overall: z.string(),
    strengths: z.string(),
    // Not "issues": GLM-5.3-Flash then wrote the issue list into it as JSON and left the issues array empty.
    weaknesses: z.string(),
    complexity: z.string(),
});

export const reviewSchema = z.object({
    score: z.number(),
    // After the issues, so the model summarizes the issues it has already listed.
    issues: z.array(issueSchema),
    summary: summarySchema,
    changeSummary: z.string(),
    questions: z.array(questionSchema),
});

// Compile-time check: the schema's inferred type is assignable to the shared types.
type Parsed = z.infer<typeof reviewSchema>;
type Expected = Omit<Review, 'reviewedCode' | 'reviewedVersionId' | 'reviewedAt' | 'servedBy' | 'scale'>;
type AssertAssignable<From extends To, To> = [From, To];
export type SchemaMatchesSharedTypes = [
    AssertAssignable<Parsed, Expected>,
    AssertAssignable<Parsed['issues'][number], Issue>,
    AssertAssignable<Parsed['questions'][number], Question>,
    AssertAssignable<Parsed['summary'], ReviewSummary>,
];

/**
Strict structured output: zod's JSON schema without the `$schema` tag and the safe-integer bounds it
adds to every int (structured outputs reject `minimum`/`maximum`). Objects already come out closed
(`additionalProperties: false`) with every field required.
*/
function strict(node: unknown): unknown {
    if (Array.isArray(node)) {
        return node.map(n => strict(n));
    }

    if (node === null || typeof node !== 'object') {
        return node;
    }

    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
        const isSafeIntBound = (key === 'minimum' || key === 'maximum') && Math.abs(value as number) === Number.MAX_SAFE_INTEGER;
        if (key !== '$schema' && !isSafeIntBound) {
            out[key] = strict(value);
        }
    }

    return out;
}

/**
The review's JSON schema, as both the Responses API and the Claude API take it.
*/
export const REVIEW_JSON_SCHEMA = strict(z.toJSONSchema(reviewSchema)) as Record<string, unknown>;

/**
The Responses API's structured-output format.
*/
export const REVIEW_FORMAT = {
    type: 'json_schema', name: 'code_review', strict: true, schema: REVIEW_JSON_SCHEMA,
} as const;

/**
The review in a model's JSON reply, or undefined when the text is not JSON or does not match the schema.
*/
export function parseReview(text: string): z.infer<typeof reviewSchema> | undefined {
    try {
        const parsed = reviewSchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : undefined;
    } catch {
        return undefined;
    }
}
