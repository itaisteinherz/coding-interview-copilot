import type {
    Issue,
    IssueCategory,
    Question,
    ReviewSummary,
    Severity,
} from '../shared/types.js';

export type ParsedReview = {
    score: number;
    issues: Issue[];
    summary: ReviewSummary;
    changeSummary: string;
    questions: Question[];
};

const SEVERITIES: readonly Severity[] = ['error', 'warning', 'info'];
const CATEGORIES: readonly IssueCategory[] = ['syntax', 'bug', 'smell', 'complexity', 'style', 'integrity'];
const SEVERITY_SET = new Set<unknown>(SEVERITIES);
const CATEGORY_SET = new Set<unknown>(CATEGORIES);

/**
The review's JSON schema, as both the Responses API and the Claude API take it.
Strict structured-output rules: every field required, `additionalProperties: false`, nullable (not optional),
no min/max (score range is enforced afterwards by normalizeScore).
*/
export const REVIEW_JSON_SCHEMA: Record<string, unknown> = {
    type: 'object',
    properties: {
        score: {type: 'number'},
        // After the issues, so the model summarizes the issues it has already listed.
        issues: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    line: {anyOf: [{type: 'integer'}, {type: 'null'}]},
                    endLine: {anyOf: [{type: 'integer'}, {type: 'null'}]},
                    severity: {type: 'string', enum: [...SEVERITIES]},
                    category: {type: 'string', enum: [...CATEGORIES]},
                    message: {type: 'string'},
                },
                required: ['line', 'endLine', 'severity', 'category', 'message'],
                additionalProperties: false,
            },
        },
        summary: {
            type: 'object',
            properties: {
                overall: {type: 'string'},
                strengths: {type: 'string'},
                // Not "issues": GLM-5.3-Flash then wrote the issue list into it as JSON and left the issues array empty.
                weaknesses: {type: 'string'},
                complexity: {type: 'string'},
            },
            required: ['overall', 'strengths', 'weaknesses', 'complexity'],
            additionalProperties: false,
        },
        changeSummary: {type: 'string'},
        questions: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    question: {type: 'string'},
                    why: {type: 'string'},
                    lines: {type: 'array', items: {type: 'integer'}},
                },
                required: ['question', 'why', 'lines'],
                additionalProperties: false,
            },
        },
    },
    required: ['score', 'issues', 'summary', 'changeSummary', 'questions'],
    additionalProperties: false,
};

/**
The Responses API's structured-output format.
*/
export const REVIEW_FORMAT = {
    type: 'json_schema', name: 'code_review', strict: true, schema: REVIEW_JSON_SCHEMA,
} as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNullableInt = (v: unknown): v is number | null => v === null || Number.isSafeInteger(v);

function parseIssue(v: unknown): Issue | undefined {
    if (!isRecord(v)) {
        return undefined;
    }

    const {line, endLine, severity, category, message} = v;
    if (typeof message !== 'string' || !isNullableInt(line) || !isNullableInt(endLine) || !SEVERITY_SET.has(severity) || !CATEGORY_SET.has(category)) {
        return undefined;
    }

    return {
        line, endLine, severity: severity as Severity, category: category as IssueCategory, message,
    };
}

function parseSummary(v: unknown): ReviewSummary | undefined {
    if (!isRecord(v)) {
        return undefined;
    }

    const {overall, strengths, weaknesses, complexity} = v;
    if (typeof overall !== 'string' || typeof strengths !== 'string' || typeof weaknesses !== 'string' || typeof complexity !== 'string') {
        return undefined;
    }

    return {
        overall, strengths, weaknesses, complexity,
    };
}

function parseQuestion(v: unknown): Question | undefined {
    if (!isRecord(v)) {
        return undefined;
    }

    const {question, why, lines} = v;
    return typeof question !== 'string' || typeof why !== 'string' || !Array.isArray(lines) || lines.some(n => !Number.isSafeInteger(n))
        ? undefined
        : {question, why, lines: [...(lines as number[])]};
}

function parseList<T>(v: unknown, parseItem: (item: unknown) => T | undefined): T[] | undefined {
    if (!Array.isArray(v)) {
        return undefined;
    }

    const out: T[] = [];
    for (const item of v as unknown[]) {
        const parsed = parseItem(item);
        if (parsed === undefined) {
            return undefined;
        }

        out.push(parsed);
    }

    return out;
}

/**
The review in a model's JSON reply, or undefined when the text is not JSON or does not match the schema.
*/
export function parseReview(text: string): ParsedReview | undefined {
    let raw: unknown;
    try {
        raw = JSON.parse(text) as unknown;
    } catch {
        return undefined;
    }

    if (!isRecord(raw) || typeof raw.score !== 'number' || !Number.isFinite(raw.score) || typeof raw.changeSummary !== 'string') {
        return undefined;
    }

    const issues = parseList(raw.issues, parseIssue);
    const summary = parseSummary(raw.summary);
    const questions = parseList(raw.questions, parseQuestion);
    if (issues === undefined || summary === undefined || questions === undefined) {
        return undefined;
    }

    return {
        score: raw.score, issues, summary, changeSummary: raw.changeSummary, questions,
    };
}
