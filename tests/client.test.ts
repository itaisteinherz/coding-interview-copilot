import { describe, expect, it, vi } from "vitest";
import OpenAI from "openai";
import { checkKey, reviewCode, type ReviewError } from "../src/review/client";
import { REVIEW_FORMAT } from "../src/review/schema";
import { SYSTEM_PROMPT, buildUserMessage } from "../src/review/prompt";
import type { Review } from "../src/shared/types";

const snap = { code: "def f():\n  pass", language: "python", versionId: 7, capturedAt: 0 };
const ctx = { problem: "P", previousQuestions: ["old"] };
const opts = { apiKey: "sk-test", model: "gpt-x", baseUrl: "https://api.example.com/v1" };
const parsed = { score: 4.3, scoreRationale: "ok", issues: [{ line: null, severity: "info", category: "style", message: "m" }], questions: [{ question: "q", why: "w", lines: [1] }] };
const mk = (parse: (...a: any[]) => any) => ({ responses: { parse } }) as unknown as OpenAI;
const ok = (extra: object = {}) => ({ status: "completed", model: "gpt-x-2026", output: [], output_parsed: parsed, ...extra });
const isErr = (r: Review | ReviewError): r is ReviewError => "kind" in r;

describe("reviewCode", () => {
  it("sends the exact request and stamps/normalizes the result", async () => {
    const parse = vi.fn().mockResolvedValue(ok());
    const r = (await reviewCode(snap, ctx, opts, mk(parse))) as Review;
    expect(parse).toHaveBeenCalledWith({
      model: "gpt-x",
      instructions: SYSTEM_PROMPT,
      input: buildUserMessage(snap, ctx),
      text: { format: REVIEW_FORMAT },
      reasoning: { effort: "medium" },
      max_output_tokens: 16000,
      store: false,
    });
    expect(r.score).toBe(4.5);
    expect(r.servedBy).toBe("gpt-x-2026");
    expect(r.reviewedVersionId).toBe(7);
    expect(typeof r.reviewedAt).toBe("number");
    expect(r.issues).toHaveLength(1);
  });
  it("no-key without a call", async () => {
    const parse = vi.fn();
    expect(await reviewCode(snap, ctx, { ...opts, apiKey: "  " }, mk(parse))).toMatchObject({ kind: "no-key" });
    expect(parse).not.toHaveBeenCalled();
  });
  it("too-large without a call", async () => {
    const parse = vi.fn();
    const r = await reviewCode({ ...snap, code: "x".repeat(100_001) }, ctx, opts, mk(parse));
    expect(r).toMatchObject({ kind: "too-large" });
    expect(parse).not.toHaveBeenCalled();
  });
  it.each([
    ["auth", new OpenAI.AuthenticationError(401, {}, "bad key", new Headers())],
    ["rate-limit", new OpenAI.RateLimitError(429, {}, "slow", new Headers())],
    ["network", new OpenAI.APIConnectionError({ message: "down" })],
    ["network", new OpenAI.APIConnectionTimeoutError()],
    ["network", new OpenAI.InternalServerError(500, {}, "boom", new Headers())],
  ])("maps %s errors", async (kind, err) => {
    expect(await reviewCode(snap, ctx, opts, mk(() => Promise.reject(err)))).toMatchObject({ kind });
  });
  it("refusal wins over parsed output", async () => {
    const out = [{ type: "message", content: [{ type: "refusal", refusal: "no can do" }] }];
    const r = await reviewCode(snap, ctx, opts, mk(async () => ok({ output: out })));
    expect(r).toMatchObject({ kind: "refusal", message: "no can do" });
  });
  it("incomplete", async () => {
    const r = await reviewCode(snap, ctx, opts, mk(async () => ok({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output_parsed: null })));
    expect(r).toMatchObject({ kind: "incomplete" });
    expect(isErr(r) && r.message).toContain("max_output_tokens");
  });
  it("bad-output when parsed is null", async () => {
    expect(await reviewCode(snap, ctx, opts, mk(async () => ok({ output_parsed: null })))).toMatchObject({ kind: "bad-output" });
  });
  it("bad-output when the SDK throws a non-API error while parsing", async () => {
    expect(await reviewCode(snap, ctx, opts, mk(() => Promise.reject(new SyntaxError("bad json"))))).toMatchObject({ kind: "bad-output" });
  });

  it("sends requests to the configured baseUrl when no client is injected", async () => {
    const urls: string[] = [];
    const orig = globalThis.fetch;
    globalThis.fetch = (async (u: any) => { urls.push(String(u instanceof Request ? u.url : u)); return new Response("{}", { status: 500 }); }) as any;
    try {
      await reviewCode(snap, ctx, { ...opts, baseUrl: "https://api.together.ai/v1" });
    } finally { globalThis.fetch = orig; }
    expect(urls[0]).toMatch(/^https:\/\/api\.together\.ai\/v1\/responses/);
  });
  it("no-key message is provider neutral", async () => {
    const r = (await reviewCode(snap, ctx, { ...opts, apiKey: "" }, mk(vi.fn()))) as ReviewError;
    expect(r.message).toBe("No API key set. Add one in the extension options.");
  });
});

describe("checkKey", () => {
  const models = (retrieve: any, list: any = async function* () {}) => ({ models: { retrieve, list } }) as unknown as OpenAI;
  const nf = () => new OpenAI.NotFoundError(404, {}, "no such route", new Headers());
  it("ok when retrieve works", async () => {
    expect(await checkKey(opts, models(async () => ({})))).toBeNull();
  });
  it("maps auth errors without falling back", async () => {
    const list = vi.fn();
    const r = await checkKey(opts, models(async () => { throw new OpenAI.AuthenticationError(401, {}, "bad", new Headers()); }, list));
    expect(r).toMatchObject({ kind: "auth" });
    expect(list).not.toHaveBeenCalled();
  });
  it("falls back to list and finds the model", async () => {
    expect(await checkKey(opts, models(async () => { throw nf(); }, async function* () { yield { id: "gpt-x" }; }))).toBeNull();
  });
  it("reports the retrieve error when the model is not listed", async () => {
    expect(await checkKey(opts, models(async () => { throw nf(); }, async function* () { yield { id: "other" }; }))).toMatchObject({ kind: "network" });
  });
  it("no-key", async () => {
    expect(await checkKey({ ...opts, apiKey: "" }, models(async () => ({})))).toMatchObject({ kind: "no-key" });
  });
});
