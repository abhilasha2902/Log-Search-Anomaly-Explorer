import { EMBEDDING_DIMS, type Embedder } from "./embedder.js";

type Extractor = (
  texts: string[],
  options: { pooling: "mean"; normalize: boolean },
) => Promise<{ tolist(): number[][] }>;

/**
 * all-MiniLM-L6-v2 run locally with Transformers.js (ONNX runtime, CPU). The first call downloads
 * the model files (about 23 MB) from Hugging Face into the cache; after that it works offline.
 * Mean pooling + normalisation gives one 384-number sentence vector per text.
 */
export class TransformersEmbedder implements Embedder {
  readonly model: string;
  private extractor: Promise<Extractor> | undefined;

  constructor(modelId = "Xenova/all-MiniLM-L6-v2") {
    this.model = modelId;
  }

  private load(): Promise<Extractor> {
    // Imported lazily so the API, tests and the hashing fallback never load the ONNX runtime.
    this.extractor ??= import("@huggingface/transformers").then(
      async ({ pipeline }) =>
        (await pipeline("feature-extraction", this.model)) as unknown as Extractor,
    );
    // A failed load must not be cached forever: the next call should be able to retry.
    this.extractor.catch(() => {
      this.extractor = undefined;
    });
    return this.extractor;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const extractor = await this.load();
    const output = await extractor(texts, { pooling: "mean", normalize: true });
    const vectors = output.tolist();
    if (vectors[0]?.length !== EMBEDDING_DIMS) {
      throw new Error(`expected ${EMBEDDING_DIMS}-dimension vectors from ${this.model}`);
    }
    return vectors;
  }
}
