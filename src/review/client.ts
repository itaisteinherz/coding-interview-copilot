import {type ReasoningEffort, isLocal, originOf} from '../settings.js';
import type {Phase, Review, Snapshot} from '../shared/types.js';
import type {ScoreScale} from '../shared/score.js';
import {checkKeyWithClaude, listClaudeModels, reviewWithClaude} from './anthropic.js';
import type {Transport} from './http.js';
import {
    NO_CAPS,
    checkKeyWithOpenAi,
    listOpenAiModels,
    reviewWithOpenAi,
    type OpenAiCaps,
} from './openai.js';
import {MAX_CODE_CHARS, type ReviewError} from './output.js';
import type {ReviewContext} from './prompt.js';

export type {ReviewError} from './output.js';
export {type ReviewContext} from './prompt.js';

type Connection = {apiKey: string; baseUrl: string};
type ReviewOptions = Connection & {
    model: string; reasoningEffort: ReasoningEffort; scale: ScoreScale; cacheKey?: string; onPhase?: (p: Phase) => void;
};

/**
How the extension talks to one kind of provider. Every provider difference lives in this table.
*/
type Provider = {
    /**
    False for a server on this computer (Ollama, LM Studio): it takes no API key.
    */
    needsKey: boolean;
    review(s: Snapshot, ctx: ReviewContext, options: ReviewOptions, transport?: Transport): Promise<Review | ReviewError>;
    checkKey(options: Connection & {model: string}, transport?: Transport): Promise<ReviewError | null>;
    listModels(options: Connection, transport?: Transport): Promise<ReviewError | {models: string[]}>;
};

/**
True for OpenAI's GPT-5.6 and later, which cache only up to explicit breakpoints; earlier models cache on
their own and reject `prompt_cache_options` with a 400.
*/
function isGptWithBreakpoints(model: string): boolean {
    const version = /^gpt-(?<major>\d+)(?:\.(?<minor>\d+))?(?:-|$)/u.exec(model)?.groups;
    if (!version) {
        return false;
    }

    const major = Number(version.major);
    return major > 5 || (major === 5 && Number(version.minor ?? 0) >= 6);
}

const openAiCompatible = (caps: OpenAiCaps, {needsKey}: {needsKey: boolean}): Provider => ({
    needsKey,
    review: async (s, ctx, options, transport) => reviewWithOpenAi(s, ctx, options, caps, transport),
    checkKey: checkKeyWithOpenAi,
    listModels: listOpenAiModels,
});

const CLAUDE: Provider = {
    needsKey: true, review: reviewWithClaude, checkKey: checkKeyWithClaude, listModels: listClaudeModels,
};
const OPENAI = openAiCompatible({cacheKey: true, breakpoints: isGptWithBreakpoints}, {needsKey: true});
const LOCAL = openAiCompatible(NO_CAPS, {needsKey: false});
// Together and any other OpenAI-compatible provider: the plain request, no OpenAI-only fields.
const COMPATIBLE = openAiCompatible(NO_CAPS, {needsKey: true});

const BY_ORIGIN = new Map<string, Provider>([
    ['https://api.anthropic.com', CLAUDE],
    ['https://api.openai.com', OPENAI],
]);

export function providerFor(baseUrl: string): Provider {
    return BY_ORIGIN.get(originOf(baseUrl)) ?? (isLocal(baseUrl) ? LOCAL : COMPATIBLE);
}

/**
True when the base URL's provider needs a key and none is set.
*/
export const isMissingKey = (o: Connection): boolean => o.apiKey.trim() === '' && providerFor(o.baseUrl).needsKey;

/**
True when this provider and model take explicit prompt-cache breakpoints.
*/
export const hasCacheBreakpoints = (o: {baseUrl: string; model: string}): boolean => providerFor(o.baseUrl) === OPENAI && isGptWithBreakpoints(o.model);

export async function reviewCode(s: Snapshot, ctx: ReviewContext, options: ReviewOptions, transport?: Transport): Promise<Review | ReviewError> {
    if (isMissingKey(options)) {
        return {kind: 'no-key', message: 'No API key set. Add one in the extension options.'};
    }

    return s.code.length > MAX_CODE_CHARS
        ? {kind: 'too-large', message: `Code is ${s.code.length} characters; the limit is ${MAX_CODE_CHARS}.`}
        : providerFor(options.baseUrl).review(s, ctx, options, transport);
}

/**
Checks the key and the model id without generating anything. Returns null when OK.
*/
export async function checkKey(options: Connection & {model: string}, transport?: Transport): Promise<ReviewError | null> {
    return isMissingKey(options) ? {kind: 'no-key', message: 'No API key set.'} : providerFor(options.baseUrl).checkKey(options, transport);
}

/**
The provider's text-generation models, sorted, for the Options page dropdown.
*/
export async function listModels(options: Connection, transport?: Transport): Promise<ReviewError | {models: string[]}> {
    return isMissingKey(options) ? {kind: 'no-key', message: 'No API key set.'} : providerFor(options.baseUrl).listModels(options, transport);
}
