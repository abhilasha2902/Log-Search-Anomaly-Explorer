import "../env.js";
import { createPool } from "../db.js";
import { loadDetectorConfig } from "../detector/config.js";
import { loadIncidentConfig } from "../incidents/config.js";
import { loadEmbeddingConfig, selectEmbedder } from "../embeddings/select.js";
import { runProject, type ProjectRunSummary } from "../pipeline.js";

/**
 * Runs the worker pipeline (anomaly detector, alert rules, incident grouping and embeddings)
 * over data that is not live (for example loggen's 2026-01-01 sample),
 * one simulated minute at a time, exactly as the worker would have if it had been running then.
 * The worker itself only looks at "now", so old data never produces anomalies there.
 *
 *   npx tsx apps/api/src/scripts/replayDetector.ts --project <project id>
 */
const MINUTE_MS = 60_000;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flag = args.indexOf("--project");
  const projectId = flag >= 0 ? args[flag + 1] : undefined;
  if (!projectId) {
    console.error("usage: replayDetector.ts --project <project id>");
    process.exit(2);
  }

  const pool = createPool();
  try {
    const range = await pool.query<{ first_ms: string | null; last_ms: string | null }>(
      `SELECT (extract(epoch FROM min(first_seen)) * 1000)::bigint::text AS first_ms,
              (extract(epoch FROM max(last_seen)) * 1000)::bigint::text AS last_ms
       FROM log_templates WHERE project_id = $1`,
      [projectId],
    );
    const { first_ms: first, last_ms: last } = range.rows[0];
    if (first === null || last === null) {
      console.error("no templates for that project; ingest some logs first");
      process.exit(1);
    }

    const embedder = await selectEmbedder(loadEmbeddingConfig(), (reason) =>
      console.warn(`embedding model unavailable (${reason}); using the hashing embedder`),
    );
    const deps = { detector: loadDetectorConfig(), incidents: loadIncidentConfig(), embedder };
    const total: ProjectRunSummary = {
      newTemplates: 0,
      spikesCreated: 0,
      spikesExtended: 0,
      alertsFired: 0,
      templatesEmbedded: 0,
      incidentsTouched: 0,
      incidentsEmbedded: 0,
    };
    const startMinute = Math.floor(Number(first) / MINUTE_MS) + 1;
    const endMinute = Math.floor(Number(last) / MINUTE_MS) + 3;
    for (let minute = startMinute; minute <= endMinute; minute++) {
      const summary = await runProject(pool, projectId, new Date(minute * MINUTE_MS + 5_000), deps);
      for (const key of Object.keys(summary) as (keyof ProjectRunSummary)[]) {
        total[key] += summary[key];
      }
    }
    console.log(
      `replayed ${endMinute - startMinute + 1} minutes: ` +
        `${total.newTemplates} new templates, ${total.spikesCreated} spikes started, ` +
        `${total.spikesExtended} spike minutes added to ongoing spikes, ` +
        `${total.alertsFired} alerts fired, ${total.incidentsTouched} incident updates ` +
        `(embeddings: ${embedder.model})`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exit(1);
});
