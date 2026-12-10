import type { Pool } from "pg";

export interface ContextLine {
  id: string;
  ts: string;
  service: string;
  level: string;
  message: string;
}

export interface ContextTemplate {
  templateId: string;
  service: string;
  template: string;
  anomalyTypes: ("new_template" | "rate_spike")[];
  /** Highest rate-spike z-score among this template's anomalies (0 if it only had a new_template). */
  maxScore: number;
  /** Events of this template inside the incident window. */
  countInWindow: number;
  /** Sample lines (ids are what the summary may cite). */
  lines: ContextLine[];
}

export interface IncidentContext {
  incidentId: string;
  windowStart: string;
  windowEnd: string;
  templates: ContextTemplate[];
  /** Every line id the model is shown; a valid citation must be one of these. */
  lineIds: Set<string>;
}

/** Lines per template: the first few and the last few inside the window. */
const FIRST_LINES = 3;
const LAST_LINES = 2;
/** Hard cap on lines in the prompt, so a big incident still fits a small model's context. */
export const MAX_CONTEXT_LINES = 40;

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/**
 * Retrieval step of the summary ("the R in RAG"): collects what the statistics found for one
 * incident plus real log lines for each anomalous template, with their database ids. The model
 * sees only this; it never queries the database itself.
 */
export async function buildIncidentContext(
  pool: Pool,
  incidentId: string,
): Promise<IncidentContext> {
  const incident = await pool.query<{ window_start: string; window_end: string }>(
    `SELECT to_char(window_start AT TIME ZONE 'UTC', ${ISO}) AS window_start,
            to_char(window_end AT TIME ZONE 'UTC', ${ISO}) AS window_end
     FROM incidents WHERE id = $1`,
    [incidentId],
  );
  const { window_start: windowStart, window_end: windowEnd } = incident.rows[0];

  const templates = await pool.query<{
    template_id: string;
    service: string;
    template: string;
    types: ("new_template" | "rate_spike")[];
    max_score: number;
  }>(
    `SELECT t.id::text AS template_id, t.service, t.template,
            array_agg(DISTINCT a.type ORDER BY a.type) AS types,
            coalesce(max(a.score) FILTER (WHERE a.type = 'rate_spike'), 0)::float8 AS max_score
     FROM anomalies a JOIN log_templates t ON t.id = a.template_id
     WHERE a.incident_id = $1
     GROUP BY t.id ORDER BY max_score DESC, t.id`,
    [incidentId],
  );

  const out: ContextTemplate[] = [];
  const lineIds = new Set<string>();
  for (const t of templates.rows) {
    const count = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM log_events
       WHERE template_id = $1 AND ts >= $2::timestamptz AND ts < $3::timestamptz`,
      [t.template_id, windowStart, windowEnd],
    );
    const lines = await pool.query<ContextLine>(
      `(SELECT id::text AS id, to_char(ts AT TIME ZONE 'UTC', ${ISO}) AS ts, service, level, message, ts AS sort_ts
        FROM log_events WHERE template_id = $1 AND ts >= $2::timestamptz AND ts < $3::timestamptz
        ORDER BY ts, id LIMIT $4)
       UNION
       (SELECT id::text AS id, to_char(ts AT TIME ZONE 'UTC', ${ISO}) AS ts, service, level, message, ts AS sort_ts
        FROM log_events WHERE template_id = $1 AND ts >= $2::timestamptz AND ts < $3::timestamptz
        ORDER BY ts DESC, id DESC LIMIT $5)
       ORDER BY sort_ts, id`,
      [t.template_id, windowStart, windowEnd, FIRST_LINES, LAST_LINES],
    );
    const room = MAX_CONTEXT_LINES - lineIds.size;
    const kept = lines.rows
      .slice(0, Math.max(0, room))
      .map(({ id, ts, service, level, message }) => ({ id, ts, service, level, message }));
    for (const line of kept) lineIds.add(line.id);
    out.push({
      templateId: t.template_id,
      service: t.service,
      template: t.template,
      anomalyTypes: t.types,
      maxScore: Math.round(t.max_score * 10) / 10,
      countInWindow: count.rows[0].count,
      lines: kept,
    });
  }
  return { incidentId, windowStart, windowEnd, templates: out, lineIds };
}
