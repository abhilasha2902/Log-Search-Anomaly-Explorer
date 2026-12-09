import { z } from "zod";
import type { Embedder } from "./embedder.js";
import { HashingEmbedder } from "./hashing.js";
import { TransformersEmbedder } from "./transformers.js";

const configSchema = z.object({
  provider: z.enum(["transformers", "hashing"]).default("transformers"),
  model: z.string().min(1).default("Xenova/all-MiniLM-L6-v2"),
});

export function loadEmbeddingConfig(env: Record<string, string | undefined> = process.env) {
  return configSchema.parse({
    provider: env.EMBEDDING_PROVIDER || undefined,
    model: env.EMBEDDING_MODEL || undefined,
  });
}

/**
 * Picks the embedder once, at worker start-up. If the real model is configured but cannot load
 * (no network on first run, missing native runtime), it falls back to the hashing embedder and
 * says so, instead of leaving incidents without vectors. Choosing once matters: vectors from the
 * two embedders must never be mixed, and the stored `embedding_model` keeps them apart anyway.
 */
export async function selectEmbedder(
  config: ReturnType<typeof loadEmbeddingConfig>,
  onFallback: (reason: string) => void = () => undefined,
  create: (model: string) => Embedder = (model) => new TransformersEmbedder(model),
): Promise<Embedder> {
  if (config.provider === "hashing") return new HashingEmbedder();
  const embedder = create(config.model);
  try {
    await embedder.embed(["warm-up"]);
    return embedder;
  } catch (error) {
    onFallback((error as Error)?.message ?? String(error));
    return new HashingEmbedder();
  }
}
