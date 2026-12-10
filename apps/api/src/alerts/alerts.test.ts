import "../env.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { createPool } from "../db.js";
import { createSession, insertEvents } from "../testing/session.js";
import { evaluateProjectAlerts } from "./evaluate.js";
import { parseRuleQuery } from "./ruleQuery.js";

const pool = createPool();
const app = createApp(pool);

beforeEach(async () => {
  await pool.query("TRUNCATE users CASCADE");
});

afterAll(async () => {
  await pool.end();
});

const rule = {
  name: "payment errors",
  query: "level:error service:payments timeout",
  threshold: 3,
  windowMinutes: 5,
  cooldownMinutes: 10,
};

/** `n` payment timeout errors, one per second starting at `start`. */
function timeouts(start: string, n: number) {
  return Array.from({ length: n }, (_, i) => ({
    ts: new Date(new Date(start).getTime() + i * 1000).toISOString(),
    service: "payments",
    level: "error",
    message: "timeout calling downstream payment processor",
  }));
}

describe("parseRuleQuery", () => {
  it("accepts the explorer syntax and rejects from:/to:", () => {
    expect(parseRuleQuery("level:error timeout", 4).where.length).toBe(2);
    expect(() => parseRuleQuery("level:error from:1h", 1)).toThrow(/from: or to:/);
    expect(() => parseRuleQuery("to:2026-01-01T00:00:00Z", 1)).toThrow(/from: or to:/);
  });
});

describe("alert rules API", () => {
  it("creates, lists, updates and deletes a rule", async () => {
    const { cookie, projectId } = await createSession(app);
    const created = await request(app)
      .post(`/projects/${projectId}/alert-rules`)
      .set("Cookie", cookie)
      .send(rule);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ ...rule, enabled: true });

    const list = await request(app).get(`/projects/${projectId}/alert-rules`).set("Cookie", cookie);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].lastFiredAt).toBeNull();

    const patched = await request(app)
      .patch(`/projects/${projectId}/alert-rules/${created.body.id}`)
      .set("Cookie", cookie)
      .send({ enabled: false, threshold: 7 });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ enabled: false, threshold: 7, name: rule.name });

    const deleted = await request(app)
      .delete(`/projects/${projectId}/alert-rules/${created.body.id}`)
      .set("Cookie", cookie);
    expect(deleted.status).toBe(204);
  });

  it("rejects invalid rules with 422", async () => {
    const { cookie, projectId } = await createSession(app);
    for (const bad of [
      { ...rule, threshold: 0 },
      { ...rule, windowMinutes: 2000 },
      { ...rule, query: "level:fatal" },
      { ...rule, query: "timeout from:1h" },
      { ...rule, name: "" },
    ]) {
      const response = await request(app)
        .post(`/projects/${projectId}/alert-rules`)
        .set("Cookie", cookie)
        .send(bad);
      expect(response.status).toBe(422);
    }
  });

  it("hides another user's project and rules (404)", async () => {
    const owner = await createSession(app);
    const other = await createSession(app);
    const created = await request(app)
      .post(`/projects/${owner.projectId}/alert-rules`)
      .set("Cookie", owner.cookie)
      .send(rule);
    expect(
      (
        await request(app)
          .get(`/projects/${owner.projectId}/alert-rules`)
          .set("Cookie", other.cookie)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .delete(`/projects/${other.projectId}/alert-rules/${created.body.id}`)
          .set("Cookie", other.cookie)
      ).status,
    ).toBe(404);
  });

  it("requires login", async () => {
    const { projectId } = await createSession(app);
    expect((await request(app).get(`/projects/${projectId}/alert-rules`)).status).toBe(401);
  });
});

describe("evaluateProjectAlerts", () => {
  async function setup() {
    const session = await createSession(app);
    await request(app)
      .post(`/projects/${session.projectId}/alert-rules`)
      .set("Cookie", session.cookie)
      .send(rule);
    return session;
  }

  it("does not fire below the threshold", async () => {
    const { projectId } = await setup();
    await insertEvents(pool, projectId, timeouts("2026-01-01T10:00:00Z", 2));
    const [result] = await evaluateProjectAlerts(pool, projectId, new Date("2026-01-01T10:01:00Z"));
    expect(result).toMatchObject({ count: 2, fired: false });
  });

  it("fires at the threshold and only counts matching events inside the window", async () => {
    const { projectId, cookie } = await setup();
    await insertEvents(pool, projectId, [
      ...timeouts("2026-01-01T10:00:00Z", 3),
      ...timeouts("2026-01-01T09:50:00Z", 5), // before the 5-minute window
      { ts: "2026-01-01T10:00:30Z", service: "payments", level: "info", message: "timeout" }, // wrong level
      { ts: "2026-01-01T10:00:30Z", service: "api", level: "error", message: "timeout" }, // wrong service
    ]);
    const [result] = await evaluateProjectAlerts(pool, projectId, new Date("2026-01-01T10:02:00Z"));
    expect(result).toMatchObject({ count: 3, fired: true });

    const events = await request(app)
      .get(`/projects/${projectId}/alert-events`)
      .set("Cookie", cookie);
    expect(events.body.items).toHaveLength(1);
    expect(events.body.items[0]).toMatchObject({
      ruleName: rule.name,
      count: 3,
      threshold: 3,
      firedAt: "2026-01-01T10:02:00.000Z",
      windowStart: "2026-01-01T09:57:00.000Z",
    });
  });

  it("stays quiet during the cooldown and fires again after it", async () => {
    const { projectId } = await setup();
    await insertEvents(pool, projectId, timeouts("2026-01-01T10:00:00Z", 3));
    await insertEvents(pool, projectId, timeouts("2026-01-01T10:12:00Z", 3));

    const at = (iso: string) => evaluateProjectAlerts(pool, projectId, new Date(iso));
    expect((await at("2026-01-01T10:01:00Z"))[0].fired).toBe(true);
    expect((await at("2026-01-01T10:02:00Z"))[0]).toMatchObject({
      fired: false,
      suppressed: "cooldown",
    });
    expect((await at("2026-01-01T10:13:00Z"))[0].fired).toBe(true);
  });

  it("is idempotent for the same moment", async () => {
    const { projectId } = await setup();
    await insertEvents(pool, projectId, timeouts("2026-01-01T10:00:00Z", 3));
    const now = new Date("2026-01-01T10:01:00Z");
    await evaluateProjectAlerts(pool, projectId, now);
    await evaluateProjectAlerts(pool, projectId, now);
    const count = await pool.query("SELECT 1 FROM alert_events WHERE project_id = $1", [projectId]);
    expect(count.rowCount).toBe(1);
  });

  it("skips disabled rules", async () => {
    const { projectId } = await setup();
    await pool.query("UPDATE alert_rules SET enabled = false WHERE project_id = $1", [projectId]);
    await insertEvents(pool, projectId, timeouts("2026-01-01T10:00:00Z", 5));
    expect(await evaluateProjectAlerts(pool, projectId, new Date("2026-01-01T10:01:00Z"))).toEqual(
      [],
    );
  });
});
