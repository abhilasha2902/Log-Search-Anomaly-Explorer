import "../env.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { createPool } from "../db.js";
import { createSession } from "../testing/session.js";
import { HashingEmbedder } from "../embeddings/hashing.js";
import { embedTemplates } from "./embedTemplates.js";
import { embedIncidents, groupAnomalies } from "./group.js";

const pool = createPool();
const app = createApp(pool);

beforeEach(async () => {
  await pool.query("TRUNCATE users CASCADE");
});

afterAll(async () => {
  await pool.end();
});

async function template(projectId: string, service: string, text: string) {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO log_templates (project_id, service, template, first_seen, last_seen)
     VALUES ($1, $2, $3, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z') RETURNING id::text AS id`,
    [projectId, service, text],
  );
  return r.rows[0].id;
}

async function anomaly(projectId: string, templateId: string, start: string, end: string) {
  await pool.query(
    `INSERT INTO anomalies (project_id, template_id, type, score, window_start, window_end)
     VALUES ($1, $2, 'rate_spike', 12, $3, $4)`,
    [projectId, templateId, start, end],
  );
}

/** Three incidents: payments timeouts at 08:00, auth failures at 09:00, payments timeouts at 10:00. */
async function seed() {
  const session = await createSession(app);
  const { projectId } = session;
  const timeout = await template(
    projectId,
    "payments",
    "timeout calling downstream payment processor",
  );
  const failedLogin = await template(projectId, "auth", "failed login attempt for <*>");
  await anomaly(projectId, timeout, "2026-01-01T08:00:00Z", "2026-01-01T08:05:00Z");
  await anomaly(projectId, failedLogin, "2026-01-01T09:00:00Z", "2026-01-01T09:05:00Z");
  await anomaly(projectId, timeout, "2026-01-01T10:00:00Z", "2026-01-01T10:05:00Z");
  const embedder = new HashingEmbedder();
  await embedTemplates(pool, projectId, embedder);
  const touched = await groupAnomalies(pool, projectId, 5);
  await embedIncidents(pool, projectId, embedder.model, touched);
  return session;
}

describe("GET /projects/:id/incidents", () => {
  it("lists incidents newest first with their services", async () => {
    const { cookie, projectId } = await seed();
    const response = await request(app)
      .get(`/projects/${projectId}/incidents`)
      .set("Cookie", cookie);
    expect(response.status).toBe(200);
    expect(response.body.items).toHaveLength(3);
    expect(response.body.items[0]).toMatchObject({
      windowStart: "2026-01-01T10:00:00.000Z",
      services: ["payments"],
      anomalyCount: 1,
      hasEmbedding: true,
      summarySource: null,
    });
  });
});

describe("GET /projects/:id/incidents/:incidentId", () => {
  it("returns anomalies and ranks the past incident with the same template first", async () => {
    const { cookie, projectId } = await seed();
    const list = await request(app).get(`/projects/${projectId}/incidents`).set("Cookie", cookie);
    const [latest, auth, earlierTimeout] = list.body.items;

    const response = await request(app)
      .get(`/projects/${projectId}/incidents/${latest.id}`)
      .set("Cookie", cookie);
    expect(response.status).toBe(200);
    expect(response.body.anomalies).toHaveLength(1);
    expect(response.body.anomalies[0].template.service).toBe("payments");
    expect(response.body.embeddingModel).toBe("hashing-v1");

    const similar = response.body.similar;
    expect(similar.map((s: { id: string }) => s.id)).toEqual([earlierTimeout.id, auth.id]);
    expect(similar[0].similarity).toBeCloseTo(1, 3);
    expect(similar[1].similarity).toBeLessThan(0.5);
    expect(similar[0].templates).toEqual([
      { service: "payments", template: "timeout calling downstream payment processor" },
    ]);
  });

  it("only looks at past incidents", async () => {
    const { cookie, projectId } = await seed();
    const list = await request(app).get(`/projects/${projectId}/incidents`).set("Cookie", cookie);
    const oldest = list.body.items[2];
    const response = await request(app)
      .get(`/projects/${projectId}/incidents/${oldest.id}`)
      .set("Cookie", cookie);
    expect(response.body.similar).toEqual([]);
  });

  it("returns 404 for unknown ids and other users' incidents", async () => {
    const owner = await seed();
    const other = await createSession(app);
    const list = await request(app)
      .get(`/projects/${owner.projectId}/incidents`)
      .set("Cookie", owner.cookie);
    const id = list.body.items[0].id;
    expect(
      (
        await request(app)
          .get(`/projects/${owner.projectId}/incidents/999999`)
          .set("Cookie", owner.cookie)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`/projects/${owner.projectId}/incidents/abc`)
          .set("Cookie", owner.cookie)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`/projects/${other.projectId}/incidents/${id}`)
          .set("Cookie", other.cookie)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`/projects/${owner.projectId}/incidents/${id}`)
          .set("Cookie", other.cookie)
      ).status,
    ).toBe(404);
  });
});
