# Phase 5 — Grounded AI summaries and evaluation (plan)

## Context

Phase 4 groups anomalies into incidents and finds similar past ones. Phase 5 adds a written
summary for an incident, produced by a local LLM (Ollama), where **every sentence must cite the
ids of real log lines**, plus an eval harness that measures the AI parts.

## Decisions

- **Retrieve, then generate (RAG).** The model never sees the database. For an incident, the API
  collects what the statistics found (template, anomaly type, z-score, count in window) and, per
  anomalous template, the first 3 and last 2 log lines in the window, capped at 40 lines. Each
  line is shown as `[<log_events.id>] <ts> <service> <LEVEL> <message>`.
- **Structured output.** The model must return `{headline, claims: [{text, citations[]}]}`.
  Ollama's `format` option is given the JSON Schema, and the answer is still validated with Zod.
- **Grounding check in code, not in the prompt.** Every citation must be one of the line ids that
  were in the prompt; invalid citations are removed, and a claim left with none is dropped. The
  number of dropped claims is stored.
- **Always works without the LLM (CLAUDE.md rule 3).** When `SUMMARY_LLM_ENABLED=false`, Ollama is
  unreachable or slow (`OLLAMA_TIMEOUT_MS`), or the answer fails validation, a deterministic
  summary is built from the same statistics and cites the same lines. The stored row records
  `source` (`llm` / `fallback`) and `fallback_reason`.
- **On demand, not in the worker.** `POST /projects/:id/incidents/:incidentId/summary` generates and
  stores one; `GET` returns the latest. A 3B model on a laptop CPU takes seconds to tens of seconds,
  which should not hold up anomaly detection.
- **Log lines are untrusted input** (prompt injection is possible: a log line can contain
  "ignore previous instructions"). Mitigations: lines are truncated to 300 characters, the model
  has no tools and cannot act, and its output is only displayed next to the cited evidence.
- **Eval harness** (`packages/eval` metrics + `npm run eval -w apps/api` script): generates loggen
  runs where each incident cause happens twice, runs the real pipeline, and reports
  - detection: incidents found per injected cause,
  - similar-incident retrieval: hit@1 (is the nearest past incident the same cause?),
  - summaries: citation validity (cited ids that were in context, before the validator removes
    the bad ones), claims dropped, and how often the fallback was used.
    It runs with whatever embedder / LLM is configured, so the same script measures hashing vs
    MiniLM and fallback vs Ollama.

## Steps

- 5.1 Summary context builder, prompt, Ollama client, validator, fallback, routes, tests.
- 5.2 Eval metrics in `packages/eval`, loggen option for custom incident schedules, eval script.
- 5.3 React: incident page with summary, citations and similar incidents; alerts page.
- 5.4 Docs: README, design decisions, learning notes, PROGRESS.
