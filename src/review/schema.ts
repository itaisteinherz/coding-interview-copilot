import {z} from 'zod';
import {zodTextFormat} from 'openai/helpers/zod';
import type {Issue, Question, Review} from '../shared/types.js';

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

export const reviewSchema = z.object({
    score: z.number(),
    scoreRationale: z.string(),
    issues: z.array(issueSchema),
    questions: z.array(questionSchema),
});

// Compile-time check: the schema's inferred type is assignable to the shared types.
type Parsed = z.infer<typeof reviewSchema>;
type Expected = Omit<Review, 'reviewedCode' | 'reviewedVersionId' | 'reviewedAt' | 'servedBy'>;
type AssertAssignable<From extends To, To> = [From, To];
export type SchemaMatchesSharedTypes = [
    AssertAssignable<Parsed, Expected>,
    AssertAssignable<Parsed['issues'][number], Issue>,
    AssertAssignable<Parsed['questions'][number], Question>,
];

export const REVIEW_FORMAT = zodTextFormat(reviewSchema, 'code_review');
