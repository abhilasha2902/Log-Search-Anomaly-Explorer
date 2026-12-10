import "../env.js";
import { writeFileSync } from "node:fs";
import os from "node:os";
import request from "supertest";
import { generate, type Incident, type IncidentCause } from "@log-explorer/loggen";
import { citationValidity, formatRatio, hitAtK, mean, reciprocalRank } from "@log-explorer/eval";
import { createApp } from "../app.js";
import { createPool } from "../db.js";
import { loadDetectorConfig } from "../detector/config.js";
import { loadEmbeddingConfig, selectEmbedder } from "../embeddings/select.js";
import { loadIncidentConfig } from "../incidents/config.js";
import { findSimilarIncidents } from "../incidents/similar.js";
import { runProject } from "../pipeline.js";
import { buildIncidentContext } from "../summaries/context.js";
import { createLlmClient, loadLlmConfig, type LlmClient } from "../summaries/llm.js";
import { summarizeIncident } from "../summaries/summarize.js";

/**
 * Measures the AI parts end to end on synthetic data with known answers:
 *   1. generate a loggen run in which every incident cause happens twice,
 *   2. ingest it through the real API and replay the worker pipeline minute by minute,
 *   3. label each incident the system found with the injected cause it overlaps,
 *   4. score detection, similar-incident retrieval and summaries.
 *
 *   npm run eval -w apps/api -- [--seed 42] [--embedder hashing|transformers] [--llm on|off] [--out file.md]
 *
 * It uses its own throwaway user and project and deletes them at the end.
 */

const MINUTE_MS = 60_000;
const SLACK_MS = 2 * MINUTE_MS;
const START = new Date("2026-01-01T00:00:00.000Z");
const DURATION_MINUTES = 120;
const COUNT = 12_000; // ~100 events per minute

const SCHEDULE: Incident[] = [
  { cause: "slow_database", service: "db", startFraction: 0.15, durationFraction: 0.04 },
  { cause: "bad_deploy", service: "api", startFraction: 0.3, durationFraction: 0.04 },
  {
    cause: "downstream_timeout_burst",
    service: "payments",
    startFraction: 0.45,
    durationFraction: 0.04,
  },
  { cause: "slow_database", service: "db", startFraction: 0.6, durationFraction: 0.04 },
  { cause: "bad_deploy", service: "api", startFraction: 0.75, durationFraction: 0.04 },
  {
    cause: "downstream_timeout_burst",
    service: "payments",
    startFraction: 0.9,
    durationFraction: 0.04,
  },
];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const seed = Number(arg("seed") ?? 42);
  const embeddingConfig = loadEmbeddingConfig({
    ...process.env,
    ...(arg("embedder") ? { EMBEDDING_PROVIDER: arg("embedder") } : {}),
  });
  const llmConfig = loadLlmConfig({
    ...process.env,
    ...(arg("llm") ? { SUMMARY_LLM_ENABLED: arg("llm") === "on" ? "true" : "false" } : {}),
  });

  const pool = createPool();
  const app = createApp(pool, { llm: null });
  const email = `eval-${Date.now()}@example.invalid`;
  try {
    let embedderNote = "";
    const embedder = await selectEmbedder(embeddingConfig, (reason) => {
      embedderNote = ` (requested ${embeddingConfig.model}, fell back: ${reason})`;
    });

    // --- 1-2. data and pipeline --------------------------------------------------------------
    await request(app).post("/auth/register").send({ email, password: "eval-password-123" });
    const login = await request(app)
      .post("/auth/login")
      .send({ email, password: "eval-password-123" });
    const cookie = [login.headers["set-cookie"]].flat() as string[];
    const project = await request(app)
      .post("/projects")
      .set("Cookie", cookie)
      .send({ name: "eval" });
    const projectId = project.body.id as string;
    const key = await request(app).post(`/projects/${projectId}/api-keys`).set("Cookie", cookie);

    const { events, groundTruth } = generate({
      seed,
      count: COUNT,
      durationMinutes: DURATION_MINUTES,
      startTime: START,
      incidents: SCHEDULE,
    });
    for (let i = 0; i < events.length; i += 500) {
      const response = await request(app)
        .post("/ingest")
        .set("x-api-key", key.body.key as string)
        .send(events.slice(i, i + 500));
      if (response.status !== 200) throw new Error(`ingest failed: HTTP ${response.status}`);
    }

    const deps = { detector: loadDetectorConfig(), incidents: loadIncidentConfig(), embedder };
    const pipelineStarted = Date.now();
    for (let minute = 1; minute <= DURATION_MINUTES + 3; minute++) {
      await runProject(
        pool,
        projectId,
        new Date(START.getTime() + minute * MINUTE_MS + 5_000),
        deps,
      );
    }
    const pipelineMs = Date.now() - pipelineStarted;

    // --- 3. label incidents ------------------------------------------------------------------
    const incidents = await pool.query<{ id: string; window_start: Date; window_end: Date }>(
      "SELECT id::text AS id, window_start, window_end FROM incidents WHERE project_id = $1 ORDER BY window_start",
      [projectId],
    );
    const truth = groundTruth.incidents.map((t) => ({
      cause: t.cause,
      start: Date.parse(t.startTs),
      end: Date.parse(t.endTs),
    }));
    const labelOf = new Map<string, IncidentCause | "unexplained">();
    for (const inc of incidents.rows) {
      const s = inc.window_start.getTime();
      const e = inc.window_end.getTime();
      const match = truth.find((t) => s < t.end + SLACK_MS && e > t.start - MINUTE_MS);
      labelOf.set(inc.id, match?.cause ?? "unexplained");
    }

    // --- 4a. detection -----------------------------------------------------------------------
    const detected = truth.map((t) =>
      incidents.rows.some((inc) => {
        const s = inc.window_start.getTime();
        const e = inc.window_end.getTime();
        return s < t.end + SLACK_MS && e > t.start - MINUTE_MS;
      }),
    );
    const unexplained = [...labelOf.values()].filter((l) => l === "unexplained").length;

    // --- 4b. retrieval: for incidents whose cause happened before, is the nearest one the same? -
    const hits: number[] = [];
    const rrs: number[] = [];
    const retrievalRows: string[] = [];
    const seenCauses = new Set<string>();
    for (const inc of incidents.rows) {
      const label = labelOf.get(inc.id)!;
      if (label !== "unexplained" && seenCauses.has(label)) {
        const similar = await findSimilarIncidents(pool, projectId, inc.id, 5);
        const ranked = similar.map((s) => labelOf.get(s.id) ?? "unexplained");
        hits.push(hitAtK(ranked, label, 1));
        rrs.push(reciprocalRank(ranked, label));
        retrievalRows.push(
          `| ${inc.id} | ${label} | ${
            similar
              .slice(0, 3)
              .map((s, i) => `${ranked[i]} (${s.similarity.toFixed(2)})`)
              .join(", ") || "none"
          } |`,
        );
      }
      if (label !== "unexplained") seenCauses.add(label);
    }

    // --- 4c. summaries -----------------------------------------------------------------------
    const llm = createLlmClient(llmConfig);
    const raw: string[] = [];
    const recording: LlmClient | null = llm && {
      model: llm.model,
      complete: async (system, user) => {
        const answer = await llm.complete(system, user);
        raw.push(answer);
        return answer;
      },
    };
    const validities: number[] = [];
    const sources: Record<string, number> = {};
    const reasons: Record<string, number> = {};
    let dropped = 0;
    let claims = 0;
    const summaryMs: number[] = [];
    for (const inc of incidents.rows) {
      raw.length = 0;
      const started = Date.now();
      const summary = await summarizeIncident(pool, inc.id, recording);
      summaryMs.push(Date.now() - started);
      sources[summary.source] = (sources[summary.source] ?? 0) + 1;
      if (summary.fallbackReason)
        reasons[summary.fallbackReason] = (reasons[summary.fallbackReason] ?? 0) + 1;
      dropped += summary.droppedClaims;
      claims += summary.claims.length;
      if (raw.length > 0) {
        // Validity of what the model wrote, before the validator cleaned it up.
        const context = await buildIncidentContext(pool, inc.id);
        try {
          const parsed = JSON.parse(raw[0]) as { claims?: { citations?: unknown[] }[] };
          const cited = (parsed.claims ?? []).flatMap((c) =>
            (c.citations ?? []).map((id) => String(id).replace(/[[\]#\s]/g, "")),
          );
          const v = citationValidity(cited, context.lineIds);
          if (v !== null) validities.push(v);
        } catch {
          // not JSON: counted through the fallback reason
        }
      }
    }

    // --- report ------------------------------------------------------------------------------
    const detectedCount = detected.filter(Boolean).length;
    const lines = [
      `# AI eval report`,
      ``,
      `Generated by \`npm run eval -w apps/api\` on ${new Date().toISOString()}.`,
      `Synthetic loggen data only (seed ${seed}, ${COUNT} events over ${DURATION_MINUTES} minutes,`,
      `each of the 3 incident causes injected twice); not a measurement on real traffic.`,
      ``,
      `- Machine: ${os.cpus()[0]?.model ?? "unknown CPU"} (${os.cpus().length} logical cores), ${process.platform}, Node ${process.version}`,
      `- Embedder: \`${embedder.model}\`${embedderNote}`,
      `- LLM: ${llm ? `\`${llm.model}\` via Ollama at ${llmConfig.url}` : "off (statistical summaries only)"}`,
      `- Worker pipeline replay: ${(pipelineMs / 1000).toFixed(1)} s for ${DURATION_MINUTES + 3} simulated minutes`,
      ``,
      `## Detection`,
      ``,
      `| Metric | Value |`,
      `| --- | --- |`,
      `| Injected incidents found | ${formatRatio(detectedCount / truth.length, detectedCount, truth.length)} |`,
      `| Incidents not matching any injected one | ${unexplained} of ${incidents.rows.length} |`,
      ``,
      `## Similar-incident retrieval`,
      ``,
      `For each incident whose cause had already happened once, the nearest past incidents`,
      `(pgvector cosine distance) are labelled with their injected cause. This is an easy test: a`,
      `repeated cause produces the same message templates, so its vector is nearly identical with`,
      `any embedder. It checks the grouping, storage and search path, not how well the model`,
      `understands meaning (that would need incidents with differently worded but related lines).`,
      ``,
      `| Metric | Value |`,
      `| --- | --- |`,
      `| Hit@1 (nearest past incident has the same cause) | ${formatRatio(
        mean(hits),
        hits.reduce((a, b) => a + b, 0),
        hits.length,
      )} |`,
      `| Mean reciprocal rank | ${formatRatio(mean(rrs))} |`,
      ``,
      `| Incident | Cause | Top 3 similar (cause, similarity) |`,
      `| --- | --- | --- |`,
      ...retrievalRows,
      ``,
      `## Summaries`,
      ``,
      `| Metric | Value |`,
      `| --- | --- |`,
      `| Summaries written | ${incidents.rows.length} (${Object.entries(sources)
        .map(([k, v]) => `${k}: ${v}`)
        .join(", ")}) |`,
      `| Fallback reasons | ${
        Object.entries(reasons)
          .map(([k, v]) => `${k}: ${v}`)
          .join(", ") || "none"
      } |`,
      `| Citation validity of the raw LLM answers | ${formatRatio(mean(validities))}${validities.length ? ` over ${validities.length} answers` : ""} |`,
      `| Claims kept / dropped by the validator | ${claims} / ${dropped} |`,
      `| Median time per summary | ${summaryMs.length ? `${[...summaryMs].sort((a, b) => a - b)[Math.floor(summaryMs.length / 2)]} ms` : "n/a"} |`,
      ``,
    ];
    const report = lines.join("\n");
    const out = arg("out");
    if (out) writeFileSync(out, report);
    process.stdout.write(report + "\n");
  } finally {
    await pool.query("DELETE FROM users WHERE email = $1", [email]);
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error((error as Error)?.message ?? error);
  process.exit(1);
});
