import { Router, type Request, type Response } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { requireAuth } from "../auth/middleware.js";
import { asyncHandler } from "../http.js";
import { assertOwnedProject } from "../projects/routes.js";
import { projectIdSchema } from "../search/schema.js";
import { severityFor, type AnomalyType } from "../anomalies/severity.js";
import { findSimilarIncidents } from "./similar.js";
import { loadIncidentConfig } from "./config.js";

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const incidentIdSchema = z.string().regex(/^\d{1,18}$/);
const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/** Extra routes (Phase 5 summaries) hook in here so they share the ownership checks. */
export interface IncidentRouteContext {
  pool: Pool;
  /** Checks the project and incident ids; sends 404/422 itself and returns null on failure. */
  resolve(req: Request, res: Response): Promise<{ projectId: string; incidentId: string } | null>;
}

export function createIncidentsRouter(
  pool: Pool,
  extend: (router: Router, context: IncidentRouteContext) => void = () => undefined,
): Router {
  const router = Router();
  router.use(requireAuth);

  async function ownedProject(req: Request, res: Response): Promise<string | null> {
    const projectId = projectIdSchema.safeParse(req.params.id);
    if (!projectId.success) {
      res.status(422).json({ error: "invalid_query", details: { id: "must be a UUID" } });
      return null;
    }
    if (!(await assertOwnedProject(pool, projectId.data, req.user!.id))) {
      res.status(404).json({ error: "project_not_found" });
      return null;
    }
    return projectId.data;
  }

  async function resolve(req: Request, res: Response) {
    const projectId = await ownedProject(req, res);
    if (!projectId) return null;
    const incidentId = incidentIdSchema.safeParse(req.params.incidentId);
    const found =
      incidentId.success &&
      ((
        await pool.query("SELECT 1 FROM incidents WHERE id = $1 AND project_id = $2", [
          incidentId.data,
          projectId,
        ])
      ).rowCount ?? 0) > 0;
    if (!incidentId.success || !found) {
      res.status(404).json({ error: "incident_not_found" });
      return null;
    }
    return { projectId, incidentId: incidentId.data };
  }

  router.get(
    "/:id/incidents",
    asyncHandler(async (req, res) => {
      const projectId = await ownedProject(req, res);
      if (!projectId) return;
      const query = listQuerySchema.safeParse(req.query);
      if (!query.success) {
        res.status(422).json({ error: "invalid_query", details: query.error.flatten() });
        return;
      }
      const result = await pool.query(
        `SELECT i.id::text AS id,
                to_char(i.window_start AT TIME ZONE 'UTC', ${ISO}) AS "windowStart",
                to_char(i.window_end AT TIME ZONE 'UTC', ${ISO}) AS "windowEnd",
                (i.embedding IS NOT NULL) AS "hasEmbedding",
                count(a.id)::int AS "anomalyCount",
                coalesce(max(a.score) FILTER (WHERE a.type = 'rate_spike'), 0)::float8 AS "maxSpikeScore",
                array_agg(DISTINCT t.service ORDER BY t.service) AS services,
                (SELECT s.source FROM incident_summaries s WHERE s.incident_id = i.id
                 ORDER BY s.created_at DESC, s.id DESC LIMIT 1) AS "summarySource"
         FROM incidents i
         JOIN anomalies a ON a.incident_id = i.id
         JOIN log_templates t ON t.id = a.template_id
         WHERE i.project_id = $1
         GROUP BY i.id
         ORDER BY i.window_start DESC, i.id DESC
         LIMIT $2`,
        [projectId, query.data.limit],
      );
      res.status(200).json({ items: result.rows });
    }),
  );

  router.get(
    "/:id/incidents/:incidentId",
    asyncHandler(async (req, res) => {
      const ids = await resolve(req, res);
      if (!ids) return;
      const incident = await pool.query(
        `SELECT id::text AS id,
                to_char(window_start AT TIME ZONE 'UTC', ${ISO}) AS "windowStart",
                to_char(window_end AT TIME ZONE 'UTC', ${ISO}) AS "windowEnd",
                embedding_model AS "embeddingModel"
         FROM incidents WHERE id = $1`,
        [ids.incidentId],
      );
      const anomalies = await pool.query<{
        id: string;
        type: AnomalyType;
        score: number;
        window_start: string;
        window_end: string;
        template_id: string;
        service: string;
        template: string;
        example_level: string | null;
      }>(
        `SELECT a.id::text AS id, a.type, a.score,
                to_char(a.window_start AT TIME ZONE 'UTC', ${ISO}) AS window_start,
                to_char(a.window_end AT TIME ZONE 'UTC', ${ISO}) AS window_end,
                t.id::text AS template_id, t.service, t.template, e.level AS example_level
         FROM anomalies a
         JOIN log_templates t ON t.id = a.template_id
         LEFT JOIN log_events e ON e.id = t.example_event_ids[1]
         WHERE a.incident_id = $1
         ORDER BY a.window_start, a.id`,
        [ids.incidentId],
      );
      const similar = await findSimilarIncidents(
        pool,
        ids.projectId,
        ids.incidentId,
        loadIncidentConfig().similarLimit,
      );
      res.status(200).json({
        ...incident.rows[0],
        anomalies: anomalies.rows.map((row) => ({
          id: row.id,
          type: row.type,
          severity: severityFor(row.type, row.score, row.example_level),
          score: row.score,
          windowStart: row.window_start,
          windowEnd: row.window_end,
          template: { id: row.template_id, service: row.service, template: row.template },
        })),
        similar,
      });
    }),
  );

  extend(router, { pool, resolve });
  return router;
}
