import type { Pool } from "pg";
import { parseRuleQuery } from "./ruleQuery.js";

const MINUTE_MS = 60_000;

export interface AlertRule {
  id: string;
  project_id: string;
  query: string;
  threshold: number;
  window_minutes: number;
  cooldown_minutes: number;
}

export interface AlertEvaluation {
  ruleId: string;
  count: number;
  fired: boolean;
  /** Why it did not fire, when it crossed the threshold but stayed quiet. */
  suppressed?: "cooldown" | "already_fired";
}

/**
 * Counts the events matching `rule` in [now - window, now) and records an alert event when the
 * count reaches the threshold, unless the rule already fired within its cooldown.
 * `now` is passed in (data time), so tests and replays are deterministic; running twice for the
 * same `now` fires at most once (unique index on rule_id + window_end).
 */
export async function evaluateRule(
  pool: Pool,
  rule: AlertRule,
  now: Date,
): Promise<AlertEvaluation> {
  const windowEnd = now;
  const windowStart = new Date(now.getTime() - rule.window_minutes * MINUTE_MS);

  // $1 project, $2 window start, $3 window end, then the rule's own placeholders.
  const filters = parseRuleQuery(rule.query, 4);
  const where = [
    "project_id = $1",
    "ts >= $2::timestamptz",
    "ts < $3::timestamptz",
    ...filters.where,
  ];
  const counted = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM log_events WHERE ${where.join(" AND ")}`,
    [rule.project_id, windowStart.toISOString(), windowEnd.toISOString(), ...filters.params],
  );
  const count = counted.rows[0].count;
  if (count < rule.threshold) return { ruleId: rule.id, count, fired: false };

  // Cooldown: one firing per incident, not one per minute while it lasts.
  const recent = await pool.query(
    `SELECT 1 FROM alert_events
     WHERE rule_id = $1 AND fired_at > $2::timestamptz - make_interval(mins => $3::int)
       AND fired_at <= $2::timestamptz
     LIMIT 1`,
    [rule.id, now.toISOString(), rule.cooldown_minutes],
  );
  if ((recent.rowCount ?? 0) > 0) {
    return { ruleId: rule.id, count, fired: false, suppressed: "cooldown" };
  }

  const inserted = await pool.query(
    `INSERT INTO alert_events (rule_id, project_id, fired_at, window_start, window_end, count, threshold)
     VALUES ($1, $2, $3, $4, $3, $5, $6)
     ON CONFLICT (rule_id, window_end) DO NOTHING`,
    [rule.id, rule.project_id, now.toISOString(), windowStart.toISOString(), count, rule.threshold],
  );
  if ((inserted.rowCount ?? 0) === 0) {
    return { ruleId: rule.id, count, fired: false, suppressed: "already_fired" };
  }
  return { ruleId: rule.id, count, fired: true };
}

/** Evaluates every enabled rule of one project. */
export async function evaluateProjectAlerts(
  pool: Pool,
  projectId: string,
  now: Date,
): Promise<AlertEvaluation[]> {
  const rules = await pool.query<AlertRule>(
    `SELECT id::text AS id, project_id, query, threshold, window_minutes, cooldown_minutes
     FROM alert_rules WHERE project_id = $1 AND enabled ORDER BY id`,
    [projectId],
  );
  const results: AlertEvaluation[] = [];
  for (const rule of rules.rows) results.push(await evaluateRule(pool, rule, now));
  return results;
}
