import { Router, type Request, type Response } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { requireAuth } from "../auth/middleware.js";
import { asyncHandler } from "../http.js";
import { assertOwnedProject } from "../projects/routes.js";
import { projectIdSchema } from "../search/schema.js";
import { MAX_QUERY_LENGTH } from "../search/types.js";
import { parseRuleQuery } from "./ruleQuery.js";

const ruleSchema = z.object({
  name: z.string().trim().min(1).max(100),
  query: z.string().max(MAX_QUERY_LENGTH),
  threshold: z.number().int().min(1).max(1_000_000),
  windowMinutes: z.number().int().min(1).max(1440),
  cooldownMinutes: z.number().int().min(0).max(1440).default(15),
  enabled: z.boolean().default(true),
});
const patchSchema = ruleSchema.partial();
const ruleIdSchema = z.string().regex(/^\d{1,18}$/);
const eventsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const RULE_COLUMNS = `id::text AS id, name, query, threshold, window_minutes AS "windowMinutes",
  cooldown_minutes AS "cooldownMinutes", enabled,
  to_char(created_at AT TIME ZONE 'UTC', ${ISO}) AS "createdAt"`;

export function createAlertsRouter(pool: Pool): Router {
  const router = Router();
  router.use(requireAuth);

  /** Resolves the project id param and checks ownership; sends the error response itself. */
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

  router.get(
    "/:id/alert-rules",
    asyncHandler(async (req, res) => {
      const projectId = await ownedProject(req, res);
      if (!projectId) return;
      const rules = await pool.query(
        `SELECT ${RULE_COLUMNS},
           (SELECT to_char(max(fired_at) AT TIME ZONE 'UTC', ${ISO}) FROM alert_events e
            WHERE e.rule_id = r.id) AS "lastFiredAt"
         FROM alert_rules r WHERE project_id = $1 ORDER BY id`,
        [projectId],
      );
      res.status(200).json({ items: rules.rows });
    }),
  );

  router.post(
    "/:id/alert-rules",
    asyncHandler(async (req, res) => {
      const projectId = await ownedProject(req, res);
      if (!projectId) return;
      const body = ruleSchema.safeParse(req.body);
      if (!body.success) {
        res.status(422).json({ error: "invalid_body", details: body.error.flatten() });
        return;
      }
      parseRuleQuery(body.data.query, 1); // throws QueryError -> 422
      const { name, query, threshold, windowMinutes, cooldownMinutes, enabled } = body.data;
      const created = await pool.query(
        `INSERT INTO alert_rules (project_id, name, query, threshold, window_minutes, cooldown_minutes, enabled)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${RULE_COLUMNS}`,
        [projectId, name, query, threshold, windowMinutes, cooldownMinutes, enabled],
      );
      res.status(201).json(created.rows[0]);
    }),
  );

  router.patch(
    "/:id/alert-rules/:ruleId",
    asyncHandler(async (req, res) => {
      const projectId = await ownedProject(req, res);
      if (!projectId) return;
      const ruleId = ruleIdSchema.safeParse(req.params.ruleId);
      const body = patchSchema.safeParse(req.body);
      if (!ruleId.success || !body.success) {
        res.status(422).json({ error: "invalid_body" });
        return;
      }
      if (body.data.query !== undefined) parseRuleQuery(body.data.query, 1);
      const d = body.data;
      const updated = await pool.query(
        `UPDATE alert_rules SET
           name = COALESCE($3, name), query = COALESCE($4, query),
           threshold = COALESCE($5, threshold), window_minutes = COALESCE($6, window_minutes),
           cooldown_minutes = COALESCE($7, cooldown_minutes), enabled = COALESCE($8, enabled)
         WHERE id = $1 AND project_id = $2 RETURNING ${RULE_COLUMNS}`,
        [
          ruleId.data,
          projectId,
          d.name ?? null,
          d.query ?? null,
          d.threshold ?? null,
          d.windowMinutes ?? null,
          d.cooldownMinutes ?? null,
          d.enabled ?? null,
        ],
      );
      if (updated.rowCount === 0) {
        res.status(404).json({ error: "rule_not_found" });
        return;
      }
      res.status(200).json(updated.rows[0]);
    }),
  );

  router.delete(
    "/:id/alert-rules/:ruleId",
    asyncHandler(async (req, res) => {
      const projectId = await ownedProject(req, res);
      if (!projectId) return;
      const ruleId = ruleIdSchema.safeParse(req.params.ruleId);
      if (!ruleId.success) {
        res.status(404).json({ error: "rule_not_found" });
        return;
      }
      const deleted = await pool.query(
        "DELETE FROM alert_rules WHERE id = $1 AND project_id = $2",
        [ruleId.data, projectId],
      );
      res.status(deleted.rowCount === 0 ? 404 : 204).end();
    }),
  );

  router.get(
    "/:id/alert-events",
    asyncHandler(async (req, res) => {
      const projectId = await ownedProject(req, res);
      if (!projectId) return;
      const query = eventsQuerySchema.safeParse(req.query);
      if (!query.success) {
        res.status(422).json({ error: "invalid_query", details: query.error.flatten() });
        return;
      }
      const events = await pool.query(
        `SELECT e.id::text AS id, e.rule_id::text AS "ruleId", r.name AS "ruleName", r.query,
                e.count, e.threshold,
                to_char(e.fired_at AT TIME ZONE 'UTC', ${ISO}) AS "firedAt",
                to_char(e.window_start AT TIME ZONE 'UTC', ${ISO}) AS "windowStart",
                to_char(e.window_end AT TIME ZONE 'UTC', ${ISO}) AS "windowEnd"
         FROM alert_events e JOIN alert_rules r ON r.id = e.rule_id
         WHERE e.project_id = $1 ORDER BY e.fired_at DESC, e.id DESC LIMIT $2`,
        [projectId, query.data.limit],
      );
      res.status(200).json({ items: events.rows });
    }),
  );

  return router;
}
