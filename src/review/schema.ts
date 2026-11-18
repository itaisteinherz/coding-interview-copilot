import { z } from "zod";
import { zodTextFormat } from "openai/helpers/zod";
import type { Issue, Question, Review } from "../shared/types";

// Strict structured-output rules: every field required, nullable (not optional),
// no min/max (score range is enforced afterwards by normalizeScore).
const IssueSchema = z.object({
  line: z.number().int().nullable(),
  severity: z.enum(["error", "warning", "info"]),
  category: z.enum(["syntax", "bug", "smell", "complexity", "style", "integrity"]),
  message: z.string(),
});
const QuestionSchema = z.object({
  question: z.string(),
  why: z.string(),
  lines: z.array(z.number().int()),
});

export const ReviewSchema = z.object({
  score: z.number(),
  scoreRationale: z.string(),
  issues: z.array(IssueSchema),
  questions: z.array(QuestionSchema),
});

// Compile-time check: the schema's inferred type is assignable to the shared types.
type Parsed = z.infer<typeof ReviewSchema>;
type Expected = Omit<Review, "reviewedVersionId" | "reviewedAt" | "servedBy">;
const _assignable: Expected = {} as Parsed;
const _issue: Issue = {} as Parsed["issues"][number];
const _question: Question = {} as Parsed["questions"][number];
void _assignable, _issue, _question;

export const REVIEW_FORMAT = zodTextFormat(ReviewSchema, "code_review");
