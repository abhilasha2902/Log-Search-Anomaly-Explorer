import { summarySchema, type Summary } from "./schema.js";

export interface ValidationResult {
  /** The summary with every citation checked; null when nothing usable is left. */
  summary: Summary | null;
  droppedClaims: number;
  droppedCitations: number;
  /** Why the answer was rejected entirely (when summary is null). */
  reason?: "not_json" | "wrong_shape" | "no_valid_claims";
}

/** "[123]", "#123" or " 123 " all mean line 123; models are inconsistent about the brackets. */
function cleanId(raw: string): string {
  return raw.replace(/[[\]#\s]/g, "");
}

/**
 * The grounding check. The model's answer is parsed and validated against the schema; then every
 * citation must be the id of a line the model was actually shown. Citations that are not are
 * removed, and a claim left with no valid citation is removed too: an uncited sentence is
 * exactly what a hallucination looks like. The model is never trusted to have done this itself.
 */
export function validateSummary(raw: string, allowedIds: Set<string>): ValidationResult {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { summary: null, droppedClaims: 0, droppedCitations: 0, reason: "not_json" };
  }
  const parsed = summarySchema.safeParse(json);
  if (!parsed.success) {
    return { summary: null, droppedClaims: 0, droppedCitations: 0, reason: "wrong_shape" };
  }

  let droppedClaims = 0;
  let droppedCitations = 0;
  const claims: Summary["claims"] = [];
  for (const claim of parsed.data.claims) {
    const cleaned = claim.citations.map(cleanId);
    const valid = [...new Set(cleaned.filter((id) => allowedIds.has(id)))];
    droppedCitations += cleaned.length - cleaned.filter((id) => allowedIds.has(id)).length;
    if (valid.length === 0) {
      droppedClaims++;
      continue;
    }
    claims.push({ text: claim.text, citations: valid });
  }
  if (claims.length === 0) {
    return { summary: null, droppedClaims, droppedCitations, reason: "no_valid_claims" };
  }
  return { summary: { headline: parsed.data.headline, claims }, droppedClaims, droppedCitations };
}
