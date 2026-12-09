import {isLocal, originOf} from '../settings.js';
import type {Review, ReviewError, Snapshot} from '../shared/types.js';
import {reviewWithClaude} from './anthropic.js';
import type {Transport} from './http.js';
import {ANTHROPIC_ORIGIN, isMissingKey} from './models.js';
import {NO_CAPS, reviewWithOpenAi, type OpenAiCaps} from './openai.js';
import {MAX_CODE_CHARS, type ReviewOptions} from './output.js';
import type {ReviewContext} from './prompt.js';

/**
How the extension reviews code with one kind of provider. Every review-path provider difference lives in this table.
*/
type Provider = {
    /**
    False for a server on this computer (Ollama, LM Studio): it takes no API key.
    */
    needsKey: boolean;
    review(s: Snapshot, ctx: ReviewContext, options: ReviewOptions, transport?: Transport): Promise<Review | ReviewError>;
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
    review: async (s, ctx, options, transport) => reviewWithOpenAi(s, ctx, options, {caps, transport}),
});

const CLAUDE: Provider = {needsKey: true, review: reviewWithClaude};
const OPENAI = openAiCompatible({...NO_CAPS, cacheKey: true, breakpoints: isGptWithBreakpoints}, {needsKey: true});
const LOCAL = openAiCompatible(NO_CAPS, {needsKey: false});
// Together and any other OpenAI-compatible provider: the plain request, no OpenAI-only fields.
const COMPATIBLE = openAiCompatible({...NO_CAPS, retryNotFound: true}, {needsKey: true});

const BY_ORIGIN = new Map<string, Provider>([
    [ANTHROPIC_ORIGIN, CLAUDE],
    ['https://api.openai.com', OPENAI],
]);

export function providerFor(baseUrl: string): Provider {
    return BY_ORIGIN.get(originOf(baseUrl)) ?? (isLocal(baseUrl) ? LOCAL : COMPATIBLE);
}

export async function reviewCode(s: Snapshot, ctx: ReviewContext, options: ReviewOptions, transport?: Transport): Promise<Review | ReviewError> {
    if (isMissingKey(options)) {
        return {kind: 'no-key', message: 'No API key set. Add one in the extension options.'};
    }

    return s.code.length > MAX_CODE_CHARS
        ? {kind: 'too-large', message: `Code is ${s.code.length} characters; the limit is ${MAX_CODE_CHARS}.`}
        : providerFor(options.baseUrl).review(s, ctx, options, transport);
}
