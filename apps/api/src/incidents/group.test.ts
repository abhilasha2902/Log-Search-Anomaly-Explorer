import "../env.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { createPool } from "../db.js";
import { createSession } from "../testing/session.js";
import { HashingEmbedder } from "../embeddings/hashing.js";
import type { Embedder } from "../embeddings/embedder.js";
import { embedTemplates } from "./embedTemplates.js";
import { embedIncidents, groupAnomalies } from "./group.js";

const pool = createPool();
const app = createApp(pool);
const hashing = new HashingEmbedder();

beforeEach(async () => {
  await pool.query("TRUNCATE users CASCADE");
});

afterAll(async () => {
  await pool.end();
});

async function addTemplate(projectId: string, service: string, template: string) {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO log_templates (project_id, service, template, first_seen, last_seen)
     VALUES ($1, $2, $3, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z') RETURNING id::text AS id`,
    [projectId, service, template],
  );
  return result.rows[0].id;
}

async function addAnomaly(
  projectId: string,
  templateId: string,
  start: string,
  end: string,
) {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO anomalies (project_id, template_id, type, score, window_start, window_end)
     VALUES ($1, $2, 'rate_spike', 8, $3, $4) RETURNING id::text AS id`,
    [projectId, templateId, start, end],
  );
  return result.rows[0].id;
}

async function incidentOf(anomalyId: string): Promise<string | null> {
  const r = await pool.query<{ incident_id: string | null }>(
    "SELECT incident_id::text AS incident_id FROM anomalies WHERE id = $1",
    [anomalyId],
  );
  return r.rows[0].incident_id;
}

describe("embedTemplates", () => {
  it("embeds every template once per model, and redoes them for a new model", async () => {
    const { projectId } = await createSession(app);
    await addTemplate(projectId, "api", "GET /orders/<*> 200");
    await addTemplate(projectId, "db", "slow query detected");
    expect(await embedTemplates(pool, projectId, hashing)).toBe(2);
    expect(await embedTemplates(pool, projectId, hashing)).toBe(0);

    const other: Embedder = { model: "other", embed: (t) => hashing.embed(t) };
    expect(await embedTemplates(pool, projectId, other)).toBe(2);
    const models = await pool.query(
      "SELECT DISTINCT embedding_model FROM log_templates WHERE project_id = $1",
      [projectId],
    );
    expect(models.rows).toEqual([{ embedding_model: "other" }]);
  });
});

describe("groupAnomalies", () => {
  it("groups anomalies that are close in time and splits ones that are far apart", async () => {
    const { projectId } = await createSession(app);
    const t1 = await addTemplate(projectId, "payments", "timeout calling downstream");
    const t2 = await addTemplate(projectId, "api", "Unhandled error handling request");
    const a = await addAnomaly(projectId, t1, "2026-01-01T10:00:00Z", "2026-01-01T10:04:00Z");
    const b = await addAnomaly(projectId, t2, "2026-01-01T10:07:00Z", "2026-01-01T10:08:00Z"); // 3 min gap
    const c = await addAnomaly(projectId, t1, "2026-01-01T11:00:00Z", "2026-01-01T11:02:00Z"); // far

    const touched = await groupAnomalies(pool, projectId, 5);
    expect(touched).toHaveLength(2);
    expect(await incidentOf(a)).toBe(await incidentOf(b));
    expect(await incidentOf(c)).not.toBe(await incidentOf(a));

    const first = await pool.query("SELECT window_start, window_end FROM incidents WHERE id = $1", [
      await incidentOf(a),
    ]);
    expect(first.rows[0].window_start.toISOString()).toBe("2026-01-01T10:00:00.000Z");
    expect(first.rows[0].window_end.toISOString()).toBe("2026-01-01T10:08:00.000Z");
  });

  it("stretches an incident when one of its spikes keeps growing", async () => {
    const { projectId } = await createSession(app);
    const t = await addTemplate(projectId, "db", "slow query detected");
    const a = await addAnomaly(projectId, t, "2026-01-01T10:00:00Z", "2026-01-01T10:01:00Z");
    await groupAnomalies(pool, projectId, 5);
    await pool.query("UPDATE anomalies SET window_end = '2026-01-01T10:09:00Z' WHERE id = $1", [a]);
    expect(await groupAnomalies(pool, projectId, 5)).toEqual([await incidentOf(a)]);
    const row = await pool.query("SELECT window_end FROM incidents WHERE id = $1", [
      await incidentOf(a),
    ]);
    expect(row.rows[0].window_end.toISOString()).toBe("2026-01-01T10:09:00.000Z");
  });

  it("is a no-op when there is nothing new", async () => {
    const { projectId } = await createSession(app);
    expect(await groupAnomalies(pool, projectId, 5)).toEqual([]);
  });
});

describe("embedIncidents", () => {
  it("embeds an incident only once all its templates are embedded by the same model", async () => {
    const { projectId } = await createSession(app);
    const t1 = await addTemplate(projectId, "payments", "timeout calling downstream");
    const t2 = await addTemplate(projectId, "api", "Unhandled error");
    await addAnomaly(projectId, t1, "2026-01-01T10:00:00Z", "2026-01-01T10:01:00Z");
    await addAnomaly(projectId, t2, "2026-01-01T10:00:00Z", "2026-01-01T10:01:00Z");
    const touched = await groupAnomalies(pool, projectId, 5);

    expect(await embedIncidents(pool, projectId, hashing.model, touched)).toBe(0); // not embedded yet
    await embedTemplates(pool, projectId, hashing);
    expect(await embedIncidents(pool, projectId, hashing.model, touched)).toBe(1);

    const row = await pool.query<{ model: string; dims: number }>(
      "SELECT embedding_model AS model, vector_dims(embedding) AS dims FROM incidents WHERE id = $1",
      [touched[0]],
    );
    expect(row.rows[0]).toEqual({ model: "hashing-v1", dims: 384 });
  });
});
