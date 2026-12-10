import { describe, expect, it } from "vitest";
import {
  EMBEDDING_DIMS,
  cosineSimilarity,
  meanVector,
  normalize,
  templateText,
  toPgVector,
  type Embedder,
} from "./embedder.js";
import { HashingEmbedder } from "./hashing.js";
import { loadEmbeddingConfig, selectEmbedder } from "./select.js";

describe("vector helpers", () => {
  it("normalises to length 1 and leaves a zero vector alone", () => {
    const v = normalize([3, 4]);
    expect(v[0]).toBeCloseTo(0.6);
    expect(v[1]).toBeCloseTo(0.8);
    expect(normalize([0, 0])).toEqual([0, 0]);
  });

  it("averages vectors and re-normalises", () => {
    const m = meanVector([
      [1, 0],
      [0, 1],
    ]);
    expect(m[0]).toBeCloseTo(Math.SQRT1_2);
    expect(m[1]).toBeCloseTo(Math.SQRT1_2);
    expect(() => meanVector([])).toThrow();
  });

  it("formats vectors for pgvector", () => {
    expect(toPgVector([1, 0.5, -2])).toBe("[1,0.5,-2]");
  });

  it("builds template text without placeholders", () => {
    expect(templateText("api", "GET /orders/<*> <*>")).toBe("api: GET /orders/");
  });
});

describe("HashingEmbedder", () => {
  const embedder = new HashingEmbedder();

  it("returns normalised 384-number vectors, deterministically", async () => {
    const [a, b] = await embedder.embed([
      "timeout calling payment processor",
      "timeout calling payment processor",
    ]);
    expect(a).toHaveLength(EMBEDDING_DIMS);
    expect(Math.hypot(...a)).toBeCloseTo(1);
    expect(a).toEqual(b);
  });

  it("scores texts that share words above unrelated ones", async () => {
    const [timeout, timeoutAgain, login] = await embedder.embed([
      "payments: timeout calling downstream payment processor",
      "payments: timeout calling downstream processor",
      "auth: user logged in",
    ]);
    expect(cosineSimilarity(timeout, timeoutAgain)).toBeGreaterThan(0.8);
    expect(cosineSimilarity(timeout, login)).toBeLessThan(0.3);
  });
});

describe("selectEmbedder", () => {
  it("defaults to the transformers provider", () => {
    expect(loadEmbeddingConfig({})).toEqual({
      provider: "transformers",
      model: "Xenova/all-MiniLM-L6-v2",
    });
    expect(() => loadEmbeddingConfig({ EMBEDDING_PROVIDER: "openai" })).toThrow();
  });

  it("uses hashing when asked", async () => {
    const embedder = await selectEmbedder({ provider: "hashing", model: "x" });
    expect(embedder.model).toBe("hashing-v1");
  });

  it("falls back to hashing when the model cannot load, and reports why", async () => {
    const broken: Embedder = {
      model: "broken",
      embed: () => Promise.reject(new Error("no network")),
    };
    const reasons: string[] = [];
    const embedder = await selectEmbedder(
      { provider: "transformers", model: "m" },
      (reason) => reasons.push(reason),
      () => broken,
    );
    expect(embedder.model).toBe("hashing-v1");
    expect(reasons).toEqual(["no network"]);
  });

  it("keeps a working model", async () => {
    const working: Embedder = {
      model: "fake-model",
      embed: (texts) => Promise.resolve(texts.map(() => new Array(EMBEDDING_DIMS).fill(0))),
    };
    const embedder = await selectEmbedder(
      { provider: "transformers", model: "m" },
      undefined,
      () => working,
    );
    expect(embedder.model).toBe("fake-model");
  });
});
