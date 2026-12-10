# Phase 4 — Alerts and embeddings (plan)

## Context

Phase 3 finds anomalies (new templates, rate spikes). Phase 4 adds two things on top:

1. **Threshold alerts**: user-defined rules such as "at least 20 `level:error service:payments`
   events in 5 minutes". Evaluated by the worker, recorded as alert events, shown in the UI.
2. **Similar past incidents**: anomalies that happen close together are grouped into an
   **incident**; each incident gets an embedding (a 384-number vector) and pgvector finds the
   most similar earlier incidents in the same project.

No LLM yet (Phase 5).

## Decisions

- **Alert rule query reuses the search parser.** A rule stores the same syntax as the search box
  (`level:error service:payments timeout`), so there is one parser and one set of tests. `from:`
  and `to:` are rejected in a rule: the rule's window decides the time range.
- **Alert evaluation runs on data time.** `evaluateAlerts(pool, projectId, now)` counts matching
  events in `[now - window, now)`. Fires when `count >= threshold` and the rule has not fired in the
  last `cooldown_minutes`. A unique index on `(rule_id, window_end)` makes re-running the same `now`
  a no-op.
- **No outbound notifications** (email, Slack, webhooks). Firing is recorded and shown in the UI.
  A webhook needs SSRF protection and retries; it is listed as a next step instead of half-built.
- **Embeddings are computed in the worker, not during ingest.** Ingest is already slower since Phase 3
  (docs/performance.md); a model call per new template would make it worse and make ingest depend
  on the model loading.
- **Embedder is an interface with two implementations:**
  - `transformers` (default): Transformers.js running `Xenova/all-MiniLM-L6-v2` locally, mean-pooled
    and normalised. Downloads the model (about 23 MB) from Hugging Face on first use, then runs
    offline.
  - `hashing`: a deterministic "feature hashing" bag-of-words vector. No download, no model. Used by
    tests and CI, and as the fallback when the model cannot load. Much weaker at meaning ("timeout"
    and "timed out" share nothing) but exact on shared words.
    The model name is stored next to every vector (`embedding_model`) and only vectors from the same
    model are compared.
- **Text embedded per template**: `"<service>: <template>"` with `<*>` placeholders removed.
- **Incident grouping**: anomalies sorted by `window_start`; an anomaly joins the latest incident in
  its project if it starts within `INCIDENT_MERGE_GAP_MINUTES` (default 5) of that incident's end,
  otherwise it opens a new incident.
- **Incident embedding** = normalised mean of its distinct templates' embeddings. Null until all
  member templates are embedded with the same model.
- **Similarity search**: `ORDER BY embedding <=> $1` (cosine distance) over earlier incidents in the
  same project and model, top 5, returned with `similarity = 1 - distance`. HNSW index
  `vector_cosine_ops`.

## Steps

- 4.1 Migrations: `alert_rules`, `alert_events`, `incidents`, `anomalies.incident_id`,
  `log_templates.embedding_model`, `incident_summaries` (used in Phase 5).
- 4.2 Alert rules API (CRUD) and evaluator, run by the worker. Tests with fixed `now`.
- 4.3 Embedder interface, hashing embedder, Transformers.js embedder with fallback. Unit tests.
- 4.4 Worker: embed templates, group anomalies into incidents, compute incident embeddings.
- 4.5 Incidents API: list, detail, similar incidents (pgvector).
- 4.6 React: Alerts page and Incidents page.
