import { describe, expect, it } from "vitest";
import { validateSummary } from "./validate.js";
import { OllamaClient, loadLlmConfig } from "./llm.js";
import { buildUserPrompt } from "./prompt.js";
import { fallbackSummary } from "./fallback.js";
import type { IncidentContext } from "./context.js";

const allowed = new Set(["10", "11", "12"]);
const answer = (claims: unknown) => JSON.stringify({ headline: "Payments timed out", claims });

describe("validateSummary", () => {
  it("keeps claims whose citations are lines the model was shown", () => {
    const result = validateSummary(
      answer([{ text: "Timeouts rose", citations: ["10", "11"] }]),
      allowed,
    );
    expect(result.summary).toEqual({
      headline: "Payments timed out",
      claims: [{ text: "Timeouts rose", citations: ["10", "11"] }],
    });
    expect(result.droppedClaims).toBe(0);
  });

  it("removes invented citations, and claims left with none", () => {
    const result = validateSummary(
      answer([
        { text: "Timeouts rose", citations: ["10", "999"] },
        { text: "The database crashed", citations: ["12345"] },
        { text: "No evidence at all", citations: [] },
      ]),
      allowed,
    );
    expect(result.summary?.claims).toEqual([{ text: "Timeouts rose", citations: ["10"] }]);
    expect(result.droppedClaims).toBe(2);
    expect(result.droppedCitations).toBe(2);
  });

  it("accepts ids written as [10], #11 or numbers, and de-duplicates them", () => {
    const result = validateSummary(
      answer([{ text: "x", citations: ["[10]", "#11", 12, "10"] }]),
      allowed,
    );
    expect(result.summary?.claims[0].citations).toEqual(["10", "11", "12"]);
  });

  it("rejects non-JSON, the wrong shape, and answers with no grounded claim", () => {
    expect(validateSummary("The payments service had problems.", allowed).reason).toBe("not_json");
    expect(validateSummary(JSON.stringify({ summary: "x" }), allowed).reason).toBe("wrong_shape");
    expect(validateSummary(answer([{ text: "x", citations: ["1"] }]), allowed)).toMatchObject({
      summary: null,
      reason: "no_valid_claims",
    });
  });
});

const context: IncidentContext = {
  incidentId: "1",
  windowStart: "2026-01-01T10:00:00.000Z",
  windowEnd: "2026-01-01T10:05:00.000Z",
  lineIds: new Set(["10", "11"]),
  templates: [
    {
      templateId: "7",
      service: "payments",
      template: "timeout calling downstream payment processor",
      anomalyTypes: ["rate_spike"],
      maxScore: 12.5,
      countInWindow: 240,
      lines: [
        {
          id: "10",
          ts: "2026-01-01T10:00:01.000Z",
          service: "payments",
          level: "error",
          message: "timeout calling downstream payment processor",
        },
        {
          id: "11",
          ts: "2026-01-01T10:04:59.000Z",
          service: "payments",
          level: "error",
          message: "timeout calling downstream payment processor",
        },
      ],
    },
  ],
};

describe("buildUserPrompt", () => {
  it("states the finding and lists every line with its id", () => {
    const prompt = buildUserPrompt(context);
    expect(prompt).toContain('service "payments"');
    expect(prompt).toContain("12.5 standard deviations");
    expect(prompt).toContain("240 matching lines");
    expect(prompt).toContain("[10] 2026-01-01T10:00:01.000Z payments ERROR timeout");
    expect(prompt).toContain("[11]");
  });
});

describe("fallbackSummary", () => {
  it("describes the statistics and cites the sample lines", () => {
    const summary = fallbackSummary(context);
    expect(summary.headline).toBe(
      "1 unusual message pattern in payments over 5 minutes starting 2026-01-01 10:00 UTC",
    );
    expect(summary.claims).toEqual([
      {
        text: 'payments: "timeout calling downstream payment processor" spiked to 12.5 standard deviations above its usual rate (240 lines in the window).',
        citations: ["10", "11"],
      },
    ]);
  });
});

describe("OllamaClient", () => {
  it("posts a JSON-constrained chat request and returns the message content", async () => {
    let sent: { url: string; body: Record<string, unknown> } | undefined;
    const fakeFetch = (async (url: URL, init: { body?: unknown }) => {
      sent = { url: String(url), body: JSON.parse(String(init.body)) };
      return new Response(JSON.stringify({ message: { role: "assistant", content: '{"ok":1}' } }));
    }) as unknown as typeof fetch;
    const client = new OllamaClient(
      { url: "http://localhost:11434", model: "llama3.2:3b", timeoutMs: 1000 },
      fakeFetch,
    );
    expect(await client.complete("sys", "user")).toBe('{"ok":1}');
    expect(sent?.url).toBe("http://localhost:11434/api/chat");
    expect(sent?.body).toMatchObject({
      model: "llama3.2:3b",
      stream: false,
      options: { temperature: 0 },
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "user" },
      ],
    });
    expect(sent?.body.format).toMatchObject({ required: ["headline", "claims"] });
  });

  it("throws on an HTTP error", async () => {
    const fakeFetch = (async () =>
      new Response("model not found", { status: 404 })) as unknown as typeof fetch;
    const client = new OllamaClient(
      { url: "http://localhost:11434", model: "x", timeoutMs: 1000 },
      fakeFetch,
    );
    await expect(client.complete("s", "u")).rejects.toThrow("HTTP 404");
  });

  it("reads its settings from the environment", () => {
    expect(loadLlmConfig({})).toEqual({
      enabled: true,
      url: "http://localhost:11434",
      model: "llama3.2:3b",
      timeoutMs: 60_000,
    });
    expect(
      loadLlmConfig({ SUMMARY_LLM_ENABLED: "false", OLLAMA_MODEL: "qwen2.5:3b" }),
    ).toMatchObject({
      enabled: false,
      model: "qwen2.5:3b",
    });
  });
});
