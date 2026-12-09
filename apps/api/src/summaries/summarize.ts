import type { Pool } from "pg";
import { buildIncidentContext } from "./context.js";
import { fallbackSummary } from "./fallback.js";
import type { LlmClient } from "./llm.js";
import { SYSTEM_PROMPT, buildUserPrompt } from "./prompt.js";
import type { Summary } from "./schema.js";
import { validateSummary } from "./validate.js";

export interface StoredSummary {
  id: string;
  incidentId: string;
  source: "llm" | "fallback";
  model: string | null;
  headline: string;
  claims: Summary["claims"];
  /** The cited lines themselves, so the UI can show the evidence next to each claim. */
  lines: Record<string, { ts: string; service: string; level: string; message: string }>;
  droppedClaims: number;
  fallbackReason: string | null;
  createdAt: string;
}

export type FallbackReason =
  "llm_disabled" | "llm_unreachable" | "not_json" | "wrong_shape" | "no_valid_claims";

/**
 * Retrieve -> generate -> validate -> store. The LLM only rewrites what the statistics found
 * into readable sentences; if it is off, unreachable, or its answer fails validation, the
 * statistical fallback is stored instead, with the reason. The endpoint therefore always
 * returns a summary whose every citation points at a real line.
 */
export async function summarizeIncident(
  pool: Pool,
  incidentId: string,
  llm: LlmClient | null,
): Promise<StoredSummary> {
  const context = await buildIncidentContext(pool, incidentId);

  let summary: Summary | null = null;
  let source: "llm" | "fallback" = "fallback";
  let fallbackReason: FallbackReason | null = null;
  let droppedClaims = 0;

  if (!llm) {
    fallbackReason = "llm_disabled";
  } else {
    try {
      const raw = await llm.complete(SYSTEM_PROMPT, buildUserPrompt(context));
      const result = validateSummary(raw, context.lineIds);
      droppedClaims = result.droppedClaims;
      if (result.summary) {
        summary = result.summary;
        source = "llm";
      } else {
        fallbackReason = result.reason!;
      }
    } catch {
      // Connection refused, timeout, HTTP error: the summary must still work without the model.
      fallbackReason = "llm_unreachable";
    }
  }
  summary ??= fallbackSummary(context);

  const inserted = await pool.query<{ id: string; created_at: string }>(
    `INSERT INTO incident_summaries
       (incident_id, source, model, content, context_event_ids, dropped_claims, fallback_reason)
     VALUES ($1, $2, $3, $4, $5::bigint[], $6, $7)
     RETURNING id::text AS id,
       to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`,
    [
      incidentId,
      source,
      source === "llm" ? llm!.model : null,
      JSON.stringify(summary),
      [...context.lineIds],
      droppedClaims,
      fallbackReason,
    ],
  );
  return loadSummary(pool, incidentId, inserted.rows[0].id) as Promise<StoredSummary>;
}

/** The latest summary for an incident (or a specific one by id), with its cited lines. */
export async function loadSummary(
  pool: Pool,
  incidentId: string,
  summaryId?: string,
): Promise<StoredSummary | null> {
  const row = await pool.query<{
    id: string;
    source: "llm" | "fallback";
    model: string | null;
    content: Summary;
    dropped_claims: number;
    fallback_reason: string | null;
    created_at: string;
  }>(
    `SELECT id::text AS id, source, model, content, dropped_claims, fallback_reason,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
     FROM incident_summaries
     WHERE incident_id = $1 AND ($2::bigint IS NULL OR id = $2)
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [incidentId, summaryId ?? null],
  );
  const s = row.rows[0];
  if (!s) return null;
  const cited = [...new Set(s.content.claims.flatMap((c) => c.citations))];
  const lines = await pool.query<{
    id: string;
    ts: string;
    service: string;
    level: string;
    message: string;
  }>(
    `SELECT id::text AS id, to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ts,
            service, level, message
     FROM log_events WHERE id = ANY($1::bigint[])`,
    [cited],
  );
  return {
    id: s.id,
    incidentId,
    source: s.source,
    model: s.model,
    headline: s.content.headline,
    claims: s.content.claims,
    lines: Object.fromEntries(lines.rows.map(({ id, ...rest }) => [id, rest])),
    droppedClaims: s.dropped_claims,
    fallbackReason: s.fallback_reason,
    createdAt: s.created_at,
  };
}
