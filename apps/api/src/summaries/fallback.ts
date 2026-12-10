import type { IncidentContext } from "./context.js";
import type { Summary } from "./schema.js";

function minutes(start: string, end: string): number {
  return Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / 60_000));
}

/**
 * The summary without an LLM: the same facts the statistics found, written from a fixed pattern,
 * citing the same sample lines. Always available, always grounded, never creative.
 */
export function fallbackSummary(context: IncidentContext): Summary {
  const services = [...new Set(context.templates.map((t) => t.service))].sort();
  const span = minutes(context.windowStart, context.windowEnd);
  const headline =
    `${context.templates.length} unusual message pattern${context.templates.length === 1 ? "" : "s"} ` +
    `in ${services.join(", ")} over ${span} minute${span === 1 ? "" : "s"} ` +
    `starting ${context.windowStart.slice(0, 16).replace("T", " ")} UTC`;

  const claims: Summary["claims"] = [];
  for (const t of context.templates) {
    const citations = t.lines.map((line) => line.id);
    if (citations.length === 0) continue; // nothing to cite (lines were outside the window)
    const what: string[] = [];
    if (t.anomalyTypes.includes("rate_spike")) {
      what.push(`spiked to ${t.maxScore} standard deviations above its usual rate`);
    }
    if (t.anomalyTypes.includes("new_template")) what.push("appeared for the first time");
    claims.push({
      text: `${t.service}: "${t.template}" ${what.join(" and ")} (${t.countInWindow} lines in the window).`,
      citations,
    });
  }
  if (claims.length === 0) {
    claims.push({ text: "No log lines were found inside the incident window.", citations: [] });
  }
  return { headline, claims: claims.slice(0, 8) };
}
