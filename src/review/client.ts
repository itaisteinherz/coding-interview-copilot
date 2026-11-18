import OpenAI from "openai";
import { normalizeScore } from "../shared/score";
import type { Review, Snapshot } from "../shared/types";
import { SYSTEM_PROMPT, buildUserMessage, type ReviewContext } from "./prompt";
import { REVIEW_FORMAT } from "./schema";

export type { ReviewContext };
export type ReviewError = {
  kind: "no-key" | "auth" | "rate-limit" | "network" | "refusal" | "incomplete" | "bad-output" | "too-large";
  message: string;
};

const MAX_CODE_CHARS = 100_000;

export function mapError(e: unknown): ReviewError {
  const message = e instanceof Error ? e.message : String(e);
  if (e instanceof OpenAI.AuthenticationError) return { kind: "auth", message };
  if (e instanceof OpenAI.RateLimitError) return { kind: "rate-limit", message };
  // APIConnectionTimeoutError subclasses APIConnectionError, so timeouts land here.
  if (e instanceof OpenAI.APIConnectionError) return { kind: "network", message };
  // Any other API failure (400, 403, 404, 5xx...) is reported as "network" with the SDK's
  // message: the panel only needs a readable one-liner, and the union has no better fit.
  if (e instanceof OpenAI.APIError) return { kind: "network", message };
  // Non-API errors thrown by the SDK while parsing the structured output.
  return { kind: "bad-output", message };
}

export async function reviewCode(
  s: Snapshot,
  ctx: ReviewContext,
  opts: { apiKey: string; model: string; baseUrl: string },
  client?: OpenAI,
): Promise<Review | ReviewError> {
  if (!opts.apiKey.trim()) return { kind: "no-key", message: "No API key set. Add one in the extension options." };
  if (s.code.length > MAX_CODE_CHARS) {
    return { kind: "too-large", message: `Code is ${s.code.length} characters; the limit is ${MAX_CODE_CHARS}.` };
  }
  // dangerouslyAllowBrowser is required in an extension service worker. It is acceptable
  // because the key is the user's own and never leaves their machine except to the configured OpenAI-compatible provider.
  const c = client ?? new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseUrl, dangerouslyAllowBrowser: true });

  let response;
  try {
    // Streaming keeps bytes flowing: Chrome kills an MV3 worker whose fetch gets no response for 30 s,
    // and a reasoning model can think that long before the first byte of a non-streamed reply.
    response = await c.responses.stream({
      model: opts.model,
      instructions: SYSTEM_PROMPT,
      input: buildUserMessage(s, ctx),
      text: { format: REVIEW_FORMAT },
      reasoning: { effort: "medium" },
      max_output_tokens: 16000,
      store: false,
    }).finalResponse();
  } catch (e) {
    return mapError(e);
  }

  for (const item of response.output ?? []) {
    if (item.type !== "message") continue;
    for (const part of item.content) {
      if (part.type === "refusal") return { kind: "refusal", message: part.refusal };
    }
  }
  if (response.status === "incomplete") {
    const reason = response.incomplete_details?.reason ?? "unknown";
    return { kind: "incomplete", message: `The model's response was cut off (${reason}).` };
  }
  const p = response.output_parsed;
  if (!p) return { kind: "bad-output", message: "The model returned no structured review." };

  return {
    score: normalizeScore(p.score),
    scoreRationale: p.scoreRationale,
    issues: p.issues,
    questions: p.questions,
    reviewedVersionId: s.versionId,
    reviewedAt: Date.now(),
    servedBy: response.model,
  };
}

/**
 * Checks the key and model name against an OpenAI-compatible provider without generating anything.
 * Returns null when OK. Some providers don't implement GET /models/{id}, so a failed retrieve
 * falls back to listing models and looking for the id.
 */
export async function checkKey(
  opts: { apiKey: string; model: string; baseUrl: string },
  client?: OpenAI,
): Promise<ReviewError | null> {
  if (!opts.apiKey.trim()) return { kind: "no-key", message: "No API key set." };
  const c = client ?? new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseUrl, dangerouslyAllowBrowser: true });
  try {
    await c.models.retrieve(opts.model);
    return null;
  } catch (e) {
    // A bad key or a connection failure won't be fixed by listing; anything else might be a missing endpoint.
    if (e instanceof OpenAI.AuthenticationError || e instanceof OpenAI.APIConnectionError) return mapError(e);
    try {
      for await (const m of c.models.list()) if (m.id === opts.model) return null;
    } catch (e2) {
      return mapError(e2);
    }
    return mapError(e);
  }
}
