import "../env.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { createPool } from "../db.js";
import { createSession, insertEvents } from "../testing/session.js";
import { groupAnomalies } from "../incidents/group.js";
import { MAX_CONTEXT_LINES, buildIncidentContext } from "./context.js";
import type { LlmClient } from "./llm.js";
import { summarizeIncident } from "./summarize.js";

const pool = createPool();

beforeEach(async () => {
  await pool.query("TRUNCATE users CASCADE");
});

afterAll(async () => {
  await pool.end();
});

/** One incident: a payments timeout spike from 10:00 to 10:05 with `n` lines, plus one line outside. */
async function seed(n = 6) {
  const app = createApp(pool, { llm: null });
  const session = await createSession(app);
  const { projectId } = session;
  const template = await pool.query<{ id: string }>(
    `INSERT INTO log_templates (project_id, service, template, first_seen, last_seen)
     VALUES ($1, 'payments', 'timeout calling downstream payment processor', '2026-01-01T09:00:00Z',
             '2026-01-01T10:05:00Z') RETURNING id::text AS id`,
    [projectId],
  );
  const templateId = template.rows[0].id;
  const lineIds = await insertEvents(
    pool,
    projectId,
    Array.from({ length: n }, (_, i) => ({
      ts: new Date(Date.parse("2026-01-01T10:00:00Z") + i * 1000).toISOString(),
      service: "payments",
      level: "error",
      message: "timeout calling downstream payment processor",
      templateId,
    })),
  );
  await insertEvents(pool, projectId, [
    {
      ts: "2026-01-01T09:30:00Z",
      service: "payments",
      level: "error",
      message: "timeout calling downstream payment processor",
      templateId,
    },
  ]);
  await pool.query(
    `INSERT INTO anomalies (project_id, template_id, type, score, window_start, window_end)
     VALUES ($1, $2, 'rate_spike', 14.2, '2026-01-01T10:00:00Z', '2026-01-01T10:05:00Z')`,
    [projectId, templateId],
  );
  const [incidentId] = await groupAnomalies(pool, projectId, 5);
  return { ...session, incidentId, lineIds };
}

const fakeLlm = (answer: string | Error): LlmClient => ({
  model: "fake-llm",
  complete: () => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)),
});

describe("buildIncidentContext", () => {
  it("picks the first 3 and last 2 lines inside the window and counts all of them", async () => {
    const { incidentId, lineIds } = await seed(10);
    const context = await buildIncidentContext(pool, incidentId);
    expect(context.templates).toHaveLength(1);
    expect(context.templates[0]).toMatchObject({
      countInWindow: 10,
      maxScore: 14.2,
      anomalyTypes: ["rate_spike"],
    });
    expect(context.templates[0].lines.map((l) => l.id)).toEqual([
      lineIds[0],
      lineIds[1],
      lineIds[2],
      lineIds[8],
      lineIds[9],
    ]);
    expect([...context.lineIds]).toHaveLength(5);
    expect(MAX_CONTEXT_LINES).toBe(40);
  });
});

describe("summarizeIncident", () => {
  it("stores an LLM summary, keeping only claims that cite lines it was shown", async () => {
    const { incidentId, lineIds } = await seed();
    const llm = fakeLlm(
      JSON.stringify({
        headline: "Payment processor timeouts",
        claims: [
          {
            text: "Payments timed out repeatedly from 10:00.",
            citations: [lineIds[0], lineIds[1]],
          },
          { text: "The database ran out of disk.", citations: ["99999999"] },
        ],
      }),
    );
    const summary = await summarizeIncident(pool, incidentId, llm);
    expect(summary).toMatchObject({
      source: "llm",
      model: "fake-llm",
      headline: "Payment processor timeouts",
      droppedClaims: 1,
      fallbackReason: null,
      claims: [
        { text: "Payments timed out repeatedly from 10:00.", citations: [lineIds[0], lineIds[1]] },
      ],
    });
    expect(summary.lines[lineIds[0]]).toMatchObject({ service: "payments", level: "error" });
  });

  it("falls back to the statistical summary when the model is off, down or wrong", async () => {
    const { incidentId } = await seed();
    const cases: [LlmClient | null, string][] = [
      [null, "llm_disabled"],
      [fakeLlm(new Error("ECONNREFUSED")), "llm_unreachable"],
      [fakeLlm("Sure! Here is a summary..."), "not_json"],
      [
        fakeLlm(JSON.stringify({ headline: "x", claims: [{ text: "y", citations: ["1"] }] })),
        "no_valid_claims",
      ],
    ];
    for (const [llm, reason] of cases) {
      const summary = await summarizeIncident(pool, incidentId, llm);
      expect(summary.source).toBe("fallback");
      expect(summary.fallbackReason).toBe(reason);
      expect(summary.headline).toContain("payments");
      // Every fallback citation is a real line that the UI can show.
      for (const claim of summary.claims) {
        for (const id of claim.citations) expect(summary.lines[id]).toBeDefined();
      }
    }
  });
});

describe("summary routes", () => {
  it("POST generates and stores a summary, GET returns the latest", async () => {
    const { cookie, projectId, incidentId } = await seed();
    const app = createApp(pool, { llm: null });
    const base = `/projects/${projectId}/incidents/${incidentId}/summary`;
    expect((await request(app).get(base).set("Cookie", cookie)).status).toBe(404);

    const created = await request(app).post(base).set("Cookie", cookie);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ source: "fallback", fallbackReason: "llm_disabled" });

    const latest = await request(app).get(base).set("Cookie", cookie);
    expect(latest.status).toBe(200);
    expect(latest.body.id).toBe(created.body.id);

    const list = await request(app).get(`/projects/${projectId}/incidents`).set("Cookie", cookie);
    expect(list.body.items[0].summarySource).toBe("fallback");
  });

  it("does not let another user summarise someone else's incident", async () => {
    const { projectId, incidentId } = await seed();
    const app = createApp(pool, { llm: null });
    const other = await createSession(app);
    const response = await request(app)
      .post(`/projects/${projectId}/incidents/${incidentId}/summary`)
      .set("Cookie", other.cookie);
    expect(response.status).toBe(404);
  });
});
