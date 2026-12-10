/** Every vector in this project has 384 numbers: the output size of all-MiniLM-L6-v2. */
export const EMBEDDING_DIMS = 384;

/**
 * Turns text into vectors whose closeness means "similar meaning". `model` is stored with every
 * vector because vectors from different models cannot be compared.
 */
export interface Embedder {
  readonly model: string;
  embed(texts: string[]): Promise<number[][]>;
}

/** Scales a vector to length 1, so cosine similarity is just the dot product. */
export function normalize(vector: number[]): number[] {
  const length = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
  return length === 0 ? vector : vector.map((x) => x / length);
}

/** Normalised average of several vectors (used for an incident made of several templates). */
export function meanVector(vectors: number[][]): number[] {
  if (vectors.length === 0) throw new Error("meanVector needs at least one vector");
  const sum = new Array<number>(vectors[0].length).fill(0);
  for (const v of vectors) for (let i = 0; i < v.length; i++) sum[i] += v[i];
  return normalize(sum);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return (
    dot /
    (Math.sqrt(a.reduce((s, x) => s + x * x, 0)) * Math.sqrt(b.reduce((s, x) => s + x * x, 0)) || 1)
  );
}

/** pgvector's text format: "[0.1,0.2,...]". Sent as a bound parameter and cast with ::vector. */
export function toPgVector(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

/** The text embedded for a template: service + template with the <*> placeholders removed. */
export function templateText(service: string, template: string): string {
  return `${service}: ${template.replace(/<\*>/g, " ")}`.replace(/\s+/g, " ").trim();
}
