import {z} from 'zod';
import {zodTextFormat} from 'openai/helpers/zod';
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

export const REVIEW_FORMAT = zodTextFormat(reviewSchema, 'code_review');
