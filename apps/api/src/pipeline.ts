import type { Pool } from "pg";
import type { DetectorConfig } from "./detector/config.js";
import { detectProject } from "./detector/detect.js";
import { evaluateProjectAlerts } from "./alerts/evaluate.js";
import type { Embedder } from "./embeddings/embedder.js";
import { embedTemplates } from "./incidents/embedTemplates.js";
import { embedIncidents, groupAnomalies } from "./incidents/group.js";
import type { IncidentConfig } from "./incidents/config.js";

export interface PipelineDeps {
  detector: DetectorConfig;
  incidents: IncidentConfig;
  embedder: Embedder;
}

export interface ProjectRunSummary {
  newTemplates: number;
  spikesCreated: number;
  spikesExtended: number;
  alertsFired: number;
  templatesEmbedded: number;
  incidentsTouched: number;
  incidentsEmbedded: number;
}

/**
 * Everything the worker does for one project in one tick, in order:
 * 1. detect anomalies (Phase 3), 2. evaluate alert rules, 3. embed new templates,
 * 4. group anomalies into incidents, 5. give changed incidents an embedding.
 * `now` is data time, so the same function replays old data (scripts/replayDetector.ts).
 */
export async function runProject(
  pool: Pool,
  projectId: string,
  now: Date,
  deps: PipelineDeps,
): Promise<ProjectRunSummary> {
  const detection = await detectProject(pool, projectId, now, deps.detector);
  const alerts = await evaluateProjectAlerts(pool, projectId, now);
  const templatesEmbedded = await embedTemplates(pool, projectId, deps.embedder);
  const touched = await groupAnomalies(pool, projectId, deps.incidents.mergeGapMinutes);
  const incidentsEmbedded = await embedIncidents(pool, projectId, deps.embedder.model, touched);
  return {
    ...detection,
    alertsFired: alerts.filter((a) => a.fired).length,
    templatesEmbedded,
    incidentsTouched: touched.length,
    incidentsEmbedded,
  };
}

export interface RunSummary extends ProjectRunSummary {
  projects: number;
  failedProjects: number;
}

/** One worker tick over every project; a failing project does not stop the others. */
export async function runAll(
  pool: Pool,
  now: Date,
  deps: PipelineDeps,
  onError: (projectId: string, error: unknown) => void = () => undefined,
): Promise<RunSummary> {
  const projects = await pool.query<{ id: string }>("SELECT id FROM projects ORDER BY created_at");
  const total: RunSummary = {
    projects: projects.rows.length,
    failedProjects: 0,
    newTemplates: 0,
    spikesCreated: 0,
    spikesExtended: 0,
    alertsFired: 0,
    templatesEmbedded: 0,
    incidentsTouched: 0,
    incidentsEmbedded: 0,
  };
  for (const { id } of projects.rows) {
    try {
      const summary = await runProject(pool, id, now, deps);
      for (const key of Object.keys(summary) as (keyof ProjectRunSummary)[]) {
        total[key] += summary[key];
      }
    } catch (error) {
      total.failedProjects++;
      onError(id, error);
    }
  }
  return total;
}
