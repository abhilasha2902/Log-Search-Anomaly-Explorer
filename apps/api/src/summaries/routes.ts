import type { Router } from "express";
import { asyncHandler } from "../http.js";
import type { IncidentRouteContext } from "../incidents/routes.js";
import type { LlmClient } from "./llm.js";
import { loadSummary, summarizeIncident } from "./summarize.js";

/** POST generates (and stores) a new summary; GET returns the latest one. */
export function addSummaryRoutes(
  router: Router,
  { pool, resolve }: IncidentRouteContext,
  llm: LlmClient | null,
): void {
  router.get(
    "/:id/incidents/:incidentId/summary",
    asyncHandler(async (req, res) => {
      const ids = await resolve(req, res);
      if (!ids) return;
      const summary = await loadSummary(pool, ids.incidentId);
      if (!summary) {
        res.status(404).json({ error: "summary_not_found" });
        return;
      }
      res.status(200).json(summary);
    }),
  );

  router.post(
    "/:id/incidents/:incidentId/summary",
    asyncHandler(async (req, res) => {
      const ids = await resolve(req, res);
      if (!ids) return;
      res.status(201).json(await summarizeIncident(pool, ids.incidentId, llm));
    }),
  );
}
