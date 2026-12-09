import type { IncidentContext } from "./context.js";

export const SYSTEM_PROMPT = `You write short incident summaries for an on-call engineer.
Rules:
- Use ONLY the facts and log lines given below. Do not guess causes that the lines do not show.
- Return JSON: {"headline": string, "claims": [{"text": string, "citations": [line id, ...]}]}.
- Every claim must cite at least one line id from the list, written exactly as shown in [brackets].
- 2 to 5 claims. Plain language. If the lines do not explain the cause, say that.`;

/** The user message: what the statistics found, then the retrieved log lines with their ids. */
export function buildUserPrompt(context: IncidentContext): string {
  const parts = [`Incident window: ${context.windowStart} to ${context.windowEnd} (UTC).`, ""];
  context.templates.forEach((t, i) => {
    const findings = t.anomalyTypes
      .map((type) =>
        type === "rate_spike"
          ? `rate spike (up to ${t.maxScore} standard deviations above normal)`
          : "message never seen before",
      )
      .join(" and ");
    parts.push(
      `Finding ${i + 1}: service "${t.service}", message pattern "${t.template}": ${findings}; ` +
        `${t.countInWindow} matching lines in the window.`,
    );
    for (const line of t.lines) {
      // Log text is untrusted input; it is shortened, and only ever shown back as cited evidence.
      const message = line.message.length > 300 ? `${line.message.slice(0, 300)}…` : line.message;
      parts.push(`[${line.id}] ${line.ts} ${line.service} ${line.level.toUpperCase()} ${message}`);
    }
    parts.push("");
  });
  return parts.join("\n");
}
