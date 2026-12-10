import type { Pool } from "pg";
import { templateText, toPgVector, type Embedder } from "../embeddings/embedder.js";

const BATCH = 64;

/**
 * Gives every template in the project an embedding from `embedder`, in batches. Templates already
 * embedded by the same model are skipped; ones embedded by another model are redone so a project
 * never mixes vector spaces. Returns how many templates were embedded.
 */
export async function embedTemplates(
  pool: Pool,
  projectId: string,
  embedder: Embedder,
): Promise<number> {
  let total = 0;
  for (;;) {
    const pending = await pool.query<{ id: string; service: string; template: string }>(
      `SELECT id::text AS id, service, template FROM log_templates
       WHERE project_id = $1 AND (embedding IS NULL OR embedding_model IS DISTINCT FROM $2)
       ORDER BY id LIMIT $3`,
      [projectId, embedder.model, BATCH],
    );
    if (pending.rows.length === 0) return total;
    const vectors = await embedder.embed(
      pending.rows.map((t) => templateText(t.service, t.template)),
    );
    for (let i = 0; i < pending.rows.length; i++) {
      await pool.query(
        "UPDATE log_templates SET embedding = $2::vector, embedding_model = $3 WHERE id = $1",
        [pending.rows[i].id, toPgVector(vectors[i]), embedder.model],
      );
    }
    total += pending.rows.length;
  }
}
