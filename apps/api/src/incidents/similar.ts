import type { Pool } from "pg";

export interface SimilarIncident {
  id: string;
  windowStart: string;
  windowEnd: string;
  /** 1 = same direction (very similar), 0 = unrelated. Cosine similarity of the two embeddings. */
  similarity: number;
  templates: { service: string; template: string }[];
}

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/**
 * The `limit` earlier incidents in the same project whose embeddings are closest to this one's.
 * `<=>` is pgvector's cosine distance (0 = same direction); the HNSW index on incidents.embedding
 * serves the ORDER BY. Only incidents embedded by the same model are compared, and only ones that
 * ended before this incident started ("past" incidents). Returns [] when this incident has no
 * embedding yet.
 */
export async function findSimilarIncidents(
  pool: Pool,
  projectId: string,
  incidentId: string,
  limit: number,
): Promise<SimilarIncident[]> {
  const result = await pool.query<{
    id: string;
    window_start: string;
    window_end: string;
    distance: number;
  }>(
    `WITH target AS (
       SELECT embedding, embedding_model, window_start FROM incidents
       WHERE id = $2 AND project_id = $1 AND embedding IS NOT NULL
     )
     SELECT i.id::text AS id,
            to_char(i.window_start AT TIME ZONE 'UTC', ${ISO}) AS window_start,
            to_char(i.window_end AT TIME ZONE 'UTC', ${ISO}) AS window_end,
            (i.embedding <=> target.embedding)::float8 AS distance
     FROM incidents i, target
     WHERE i.project_id = $1 AND i.id <> $2
       AND i.embedding_model = target.embedding_model
       AND i.window_end < target.window_start
     ORDER BY i.embedding <=> target.embedding
     LIMIT $3`,
    [projectId, incidentId, limit],
  );
  if (result.rows.length === 0) return [];

  const templates = await pool.query<{ incident_id: string; service: string; template: string }>(
    `SELECT DISTINCT a.incident_id::text AS incident_id, t.service, t.template
     FROM anomalies a JOIN log_templates t ON t.id = a.template_id
     WHERE a.incident_id = ANY($1::bigint[]) ORDER BY 1, 2, 3`,
    [result.rows.map((r) => r.id)],
  );
  return result.rows.map((row) => ({
    id: row.id,
    windowStart: row.window_start,
    windowEnd: row.window_end,
    similarity: Math.round((1 - row.distance) * 1000) / 1000,
    templates: templates.rows
      .filter((t) => t.incident_id === row.id)
      .map(({ service, template }) => ({ service, template })),
  }));
}
