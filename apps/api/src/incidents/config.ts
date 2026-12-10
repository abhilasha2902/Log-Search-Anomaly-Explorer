import { z } from "zod";

const schema = z.object({
  /** Anomalies starting within this many minutes of an incident's end join that incident. */
  mergeGapMinutes: z.coerce.number().int().min(0).max(1440).default(5),
  /** How many similar past incidents to return. */
  similarLimit: z.coerce.number().int().min(1).max(50).default(5),
});

export type IncidentConfig = z.infer<typeof schema>;

export function loadIncidentConfig(
  env: Record<string, string | undefined> = process.env,
): IncidentConfig {
  return schema.parse({
    mergeGapMinutes: env.INCIDENT_MERGE_GAP_MINUTES || undefined,
    similarLimit: env.SIMILAR_INCIDENTS_LIMIT || undefined,
  });
}
