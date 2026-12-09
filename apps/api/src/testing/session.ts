import type { Express } from "express";
import type { Pool } from "pg";
import request from "supertest";

export interface Session {
  cookie: string[];
  projectId: string;
}

/** Registers a fresh user, logs in and creates one project. Test-only helper. */
export async function createSession(app: Express): Promise<Session> {
  const email = `test-${Math.random().toString(36).slice(2)}@example.com`;
  await request(app).post("/auth/register").send({ email, password: "password123" });
  const login = await request(app).post("/auth/login").send({ email, password: "password123" });
  const cookie = [login.headers["set-cookie"]].flat() as string[];
  const project = await request(app).post("/projects").set("Cookie", cookie).send({ name: "demo" });
  return { cookie, projectId: project.body.id as string };
}

/** Inserts log events directly (bypassing ingest) and returns their ids in order. */
export async function insertEvents(
  pool: Pool,
  projectId: string,
  events: { ts: string; service: string; level: string; message: string; templateId?: string }[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const e of events) {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO log_events (project_id, ts, service, level, message, template_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::text AS id`,
      [projectId, e.ts, e.service, e.level, e.message, e.templateId ?? null],
    );
    ids.push(result.rows[0].id);
  }
  return ids;
}
