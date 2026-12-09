import { EMBEDDING_DIMS, normalize, type Embedder } from "./embedder.js";

/** FNV-1a 32-bit: a tiny, fast, well-spread string hash. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function features(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const out: string[] = [];
  for (const word of words) {
    out.push(`w:${word}`);
    // Character trigrams let related word forms share something ("timeout" / "timed").
    const padded = `^${word}$`;
    for (let i = 0; i + 3 <= padded.length; i++) out.push(`c:${padded.slice(i, i + 3)}`);
  }
  return out;
}

/**
 * "Feature hashing": every word and character trigram is hashed to one of 384 slots and adds +1
 * or -1 there (the sign comes from a second hash, so collisions tend to cancel out instead of
 * piling up). No model and no download, fully deterministic. It sees shared words and spelling,
 * not meaning: the fallback when the real model is not available, and what tests and CI use.
 */
export class HashingEmbedder implements Embedder {
  readonly model = "hashing-v1";

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => {
      const vector = new Array<number>(EMBEDDING_DIMS).fill(0);
      for (const feature of features(text)) {
        const weight = feature.startsWith("w:") ? 1 : 0.5;
        const sign = fnv1a(`s:${feature}`) % 2 === 0 ? 1 : -1;
        vector[fnv1a(feature) % EMBEDDING_DIMS] += sign * weight;
      }
      return normalize(vector);
    });
  }
}
