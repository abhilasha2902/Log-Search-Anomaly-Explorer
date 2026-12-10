import type { Pool } from "pg";
import { meanVector, toPgVector } from "../embeddings/embedder.js";

/**
 * Puts every anomaly that has no incident yet into one. Anomalies are taken oldest first; one
 * joins the project's most recent incident when it starts no more than `gapMinutes` after that
 * incident ends, otherwise it opens a new incident. Afterwards each touched incident's window is
 * stretched to cover all its anomalies (a rate spike can keep growing after it was grouped).
 * Returns the ids of incidents that were created or changed.
 */
export async function groupAnomalies(
  pool: Pool,
  projectId: string,
  gapMinutes: number,
): Promise<string[]> {
  const loose = await pool.query<{ id: string; window_start: Date; window_end: Date }>(
    `SELECT id::text AS id, window_start, window_end FROM anomalies
     WHERE project_id = $1 AND incident_id IS NULL ORDER BY window_start, id`,
    [projectId],
  );
  const touched = new Set<string>();
  for (const anomaly of loose.rows) {
    const near = await pool.query<{ id: string }>(
      `SELECT id::text AS id FROM incidents
       WHERE project_id = $1
         AND window_end >= $2::timestamptz - make_interval(mins => $4::int)
         AND window_start <= $3::timestamptz + make_interval(mins => $4::int)
       ORDER BY window_end DESC, id DESC LIMIT 1`,
      [projectId, anomaly.window_start, anomaly.window_end, gapMinutes],
    );
    let incidentId = near.rows[0]?.id;
    if (!incidentId) {
      const created = await pool.query<{ id: string }>(
        `INSERT INTO incidents (project_id, window_start, window_end) VALUES ($1, $2, $3)
         RETURNING id::text AS id`,
        [projectId, anomaly.window_start, anomaly.window_end],
      );
      incidentId = created.rows[0].id;
    }
    await pool.query("UPDATE anomalies SET incident_id = $2 WHERE id = $1", [
      anomaly.id,
      incidentId,
    ]);
    touched.add(incidentId);
  }

  // Windows follow their anomalies, including spikes that were extended after being grouped.
  const stretched = await pool.query<{ id: string }>(
    `UPDATE incidents i SET window_start = s.min_start, window_end = s.max_end
     FROM (SELECT incident_id, min(window_start) AS min_start, max(window_end) AS max_end
           FROM anomalies WHERE project_id = $1 AND incident_id IS NOT NULL GROUP BY incident_id) s
     WHERE i.id = s.incident_id AND (i.window_start <> s.min_start OR i.window_end <> s.max_end)
     RETURNING i.id::text AS id`,
    [projectId],
  );
  for (const row of stretched.rows) touched.add(row.id);
  return [...touched];
}

/**
 * Sets an incident's embedding to the normalised mean of its distinct templates' embeddings.
 * Only when every member template has been embedded by `model`; otherwise the incident keeps a
 * null embedding (and is left out of similarity search) until the next run.
 */
export async function embedIncidents(
  pool: Pool,
  projectId: string,
  model: string,
  incidentIds: string[],
): Promise<number> {
  // Also pick up incidents that never got a vector, or got one from another model.
  const targets = await pool.query<{ id: string }>(
    `SELECT id::text AS id FROM incidents
     WHERE project_id = $1
       AND (id = ANY($2::bigint[]) OR embedding IS NULL OR embedding_model IS DISTINCT FROM $3)`,
    [projectId, incidentIds, model],
  );
  let embedded = 0;
  for (const { id } of targets.rows) {
    const members = await pool.query<{ embedding: string | null; embedding_model: string | null }>(
      `SELECT DISTINCT t.id, t.embedding::text AS embedding, t.embedding_model
       FROM anomalies a JOIN log_templates t ON t.id = a.template_id
       WHERE a.incident_id = $1`,
      [id],
    );
    const ready =
      members.rows.length > 0 &&
      members.rows.every((m) => m.embedding !== null && m.embedding_model === model);
    if (!ready) continue;
    const vector = meanVector(members.rows.map((m) => JSON.parse(m.embedding!) as number[]));
    await pool.query(
      "UPDATE incidents SET embedding = $2::vector, embedding_model = $3 WHERE id = $1",
      [id, toPgVector(vector), model],
    );
    embedded++;
  }
  return embedded;
}
