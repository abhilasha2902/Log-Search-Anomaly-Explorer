export const shorthands = undefined;

export async function up(pgm) {
  pgm.createTable("incident_summaries", {
    id: { type: "bigserial", primaryKey: true },
    incident_id: { type: "bigint", notNull: true, references: "incidents", onDelete: "cascade" },
    // 'llm' when the model's answer passed validation, 'fallback' when it was built from statistics.
    source: { type: "text", notNull: true },
    model: { type: "text" },
    // { headline, claims: [{ text, citations: [eventId] }] }
    content: { type: "jsonb", notNull: true },
    // Every log line id the model was shown; citations must be a subset of these.
    context_event_ids: { type: "bigint[]", notNull: true },
    // Claims removed because they cited nothing valid, and why the fallback was used (if it was).
    dropped_claims: { type: "integer", notNull: true, default: 0 },
    fallback_reason: { type: "text" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.addConstraint("incident_summaries", "incident_summaries_source_check", {
    check: "source IN ('llm', 'fallback')",
  });
  pgm.createIndex("incident_summaries", ["incident_id", { name: "created_at", sort: "DESC" }]);
}

export async function down(pgm) {
  pgm.dropTable("incident_summaries");
}
