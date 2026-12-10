export const shorthands = undefined;

export async function up(pgm) {
  pgm.createTable("alert_rules", {
    id: { type: "bigserial", primaryKey: true },
    project_id: { type: "uuid", notNull: true, references: "projects", onDelete: "cascade" },
    name: { type: "text", notNull: true },
    // Same search syntax as the explorer (level:error service:api timeout), without from:/to:.
    query: { type: "text", notNull: true },
    // Fire when at least `threshold` matching events arrived in the last `window_minutes`.
    threshold: { type: "integer", notNull: true },
    window_minutes: { type: "integer", notNull: true },
    // After firing, stay quiet this long so one incident does not fire every minute.
    cooldown_minutes: { type: "integer", notNull: true, default: 15 },
    enabled: { type: "boolean", notNull: true, default: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.addConstraint("alert_rules", "alert_rules_threshold_check", { check: "threshold >= 1" });
  pgm.addConstraint("alert_rules", "alert_rules_window_check", {
    check: "window_minutes BETWEEN 1 AND 1440",
  });
  pgm.addConstraint("alert_rules", "alert_rules_cooldown_check", {
    check: "cooldown_minutes BETWEEN 0 AND 1440",
  });
  pgm.createIndex("alert_rules", "project_id");

  pgm.createTable("alert_events", {
    id: { type: "bigserial", primaryKey: true },
    rule_id: { type: "bigint", notNull: true, references: "alert_rules", onDelete: "cascade" },
    project_id: { type: "uuid", notNull: true, references: "projects", onDelete: "cascade" },
    fired_at: { type: "timestamptz", notNull: true },
    window_start: { type: "timestamptz", notNull: true },
    window_end: { type: "timestamptz", notNull: true },
    count: { type: "integer", notNull: true },
    threshold: { type: "integer", notNull: true },
  });
  // Re-running the evaluator for the same moment must not fire twice.
  pgm.createIndex("alert_events", ["rule_id", "window_end"], { unique: true });
  pgm.createIndex("alert_events", ["project_id", { name: "fired_at", sort: "DESC" }]);
}

export async function down(pgm) {
  pgm.dropTable("alert_events");
  pgm.dropTable("alert_rules");
}
