export const shorthands = undefined;

export async function up(pgm) {
  // Which model produced a template's embedding. Vectors from different models live in
  // different "spaces" and must never be compared with each other.
  pgm.addColumn("log_templates", { embedding_model: { type: "text" } });

  // An incident is a group of anomalies in one project that happened close together in time.
  pgm.createTable("incidents", {
    id: { type: "bigserial", primaryKey: true },
    project_id: { type: "uuid", notNull: true, references: "projects", onDelete: "cascade" },
    window_start: { type: "timestamptz", notNull: true },
    window_end: { type: "timestamptz", notNull: true },
    // Mean of the member templates' embeddings (normalised); null until they are all embedded.
    embedding: { type: "vector(384)" },
    embedding_model: { type: "text" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("incidents", ["project_id", { name: "window_start", sort: "DESC" }]);
  // Approximate nearest-neighbour index for cosine distance (the <=> operator).
  pgm.sql(
    "CREATE INDEX idx_incidents_embedding_hnsw ON incidents USING hnsw (embedding vector_cosine_ops)",
  );

  pgm.addColumn("anomalies", {
    incident_id: { type: "bigint", references: "incidents", onDelete: "set null" },
  });
  pgm.createIndex("anomalies", "incident_id");
}

export async function down(pgm) {
  pgm.dropColumn("anomalies", "incident_id");
  pgm.dropTable("incidents");
  pgm.dropColumn("log_templates", "embedding_model");
}
