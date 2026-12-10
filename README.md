# Log Search & Anomaly Explorer

## Problem statement

Teams running small services accumulate logs with no good way to search them, notice
when something new or unusual appears, or quickly understand what an incident was
about. This project is a self-hosted, free/open-source log search and anomaly
explorer: it ingests structured logs, makes them searchable, mines them into
templates, flags anomalies (new templates, rate spikes), surfaces similar past
incidents, and uses a local LLM to write grounded incident summaries that cite the
actual log lines they're based on.

## Features

- Batch ingestion API (`POST /ingest`, API-key auth, Zod-validated), stored in PostgreSQL
- Search syntax over logs (`level:error service:api timeout`) on full-text search with a GIN index,
  cursor pagination and an events-per-minute chart
- Drain-style template mining to group similar log lines
- Anomaly detection: new templates and EWMA z-score rate spikes
- Threshold alert rules ("at least N matching lines in M minutes", with a cool-down)
- Incidents (anomalies grouped in time) and similar-past-incident search with pgvector
  (all-MiniLM-L6-v2 embeddings via Transformers.js, with a no-model fallback)
- Incident summaries written by a local LLM (Ollama) from retrieved log lines; every claim must cite
  real line ids, checked in code, with a statistical fallback when the LLM is unavailable
- React dashboard: Explorer, Templates, Anomalies, Incidents, Alerts
- Eval harness measuring detection, retrieval and summary grounding on synthetic data

## How it fits together

```text
app --POST /ingest--> API: validate -> store log_events -> Drain template -> per-minute counts
                                                                     |
worker (every minute, per project):                                  v
  1. detect anomalies (new template, rate spike)  ----------->  anomalies
  2. evaluate alert rules (count matching lines)  ----------->  alert_events
  3. embed new templates (MiniLM or hashing)      ----------->  log_templates.embedding
  4. group anomalies close in time into incidents ----------->  incidents (+ embedding, HNSW)

browser -> API: search logs | templates | anomalies | alerts | incidents
           incident page: similar incidents (pgvector <=>) and
           POST summary -> retrieve lines -> Ollama -> validate citations -> store (or fallback)
```

Design write-ups: `docs/design-decisions.md` (trade-offs and known gaps) and
`docs/learning/phase-0.md` … `phase-5.md` (plain-language explanations of each concept).

## Stack

Monorepo (npm workspaces): `apps/api` (Node 22, Express, TypeScript), `apps/web`
(React + Vite + TypeScript), `packages/loggen`, `packages/eval`, plus `docs/`.

PostgreSQL 16 + pgvector, node-pg-migrate, `pg`. Zod, Pino, Vitest + Supertest,
fast-check, Playwright, autocannon, ESLint + Prettier. Embeddings via
Transformers.js (`all-MiniLM-L6-v2`). LLM via Ollama, run locally. CI on GitHub
Actions with a pgvector Postgres service container.

Free and open-source only — no paid APIs, no cloud LLMs.

## Status

Tracked in [`docs/PROGRESS.md`](docs/PROGRESS.md). Phases 0-5 are built; Phase 6 (quality and
shipping) has not started.

## How to run

Filled in as each phase lands. Everything below is PowerShell, with Docker Desktop running.

```powershell
npm install
Copy-Item .env.example .env              # first time only; local-only defaults, no real secrets
docker compose up -d --wait              # Postgres + pgvector; blocks until its healthcheck passes
npm run migrate:up -w apps/api
npm run verify                           # lint + typecheck + tests (needs the database above)
```

Start the API (http://localhost:3000) and the web app (http://localhost:5173) in two terminals:

```powershell
npm run dev -w apps/api
npm run dev -w apps/web
```

In development the browser only talks to the Vite server, which forwards `/api/*` to the API.
That keeps the login cookie same-origin, so no extra cookie or CORS settings are needed.

### Try the explorer with sample data

1. Open http://localhost:5173, create an account, and create a project in the page header.
2. Create an API key, generate synthetic logs with loggen, and ingest them (PowerShell; use the
   email and password you registered with):

```powershell
$cred = @{ email = "you@example.com"; password = "your-password" } | ConvertTo-Json
Invoke-RestMethod http://localhost:3000/auth/login -Method Post -ContentType application/json -Body $cred -SessionVariable session | Out-Null
$project = Invoke-RestMethod http://localhost:3000/projects -WebSession $session   # pick your project (use $project[0] if several)
$key = (Invoke-RestMethod "http://localhost:3000/projects/$($project.id)/api-keys" -Method Post -WebSession $session).key

npx tsx packages/loggen/src/cli.ts --seed 42 --count 5000 --out logs.json --truth truth.json
$events = Get-Content logs.json -Raw | ConvertFrom-Json
for ($i = 0; $i -lt $events.Count; $i += 1000) {
  $batch = $events[$i..([Math]::Min($i + 999, $events.Count - 1))]
  Invoke-RestMethod http://localhost:3000/ingest -Method Post -Headers @{ "x-api-key" = $key } `
    -ContentType application/json -Body (ConvertTo-Json -InputObject @($batch) -Depth 5) | Out-Null
}
```

The generated events carry fixed timestamps from 2026-01-01 00:00 to 01:00 UTC, so choose
**Custom range** with From `2026-01-01T00:00Z` and To `2026-01-01T01:01Z` (`to` is exclusive).
The "Any time" and "Last N" options will not show them, and the chart defaults to the last hour.
`logs.json` and `truth.json` are generated files; do not commit them.

### Templates and anomalies (Phase 3)

Ingestion groups every line into a template (`GET /orders/<*> <*>`) and counts it per minute.
Templates are on the **Templates** page; anomalies on the **Anomalies** page.

Anomalies are found by a separate worker process. In a third terminal:

```powershell
npm run worker -w apps/api      # checks every minute (WORKER_INTERVAL_MS); Ctrl+C to stop
```

The worker only judges the last minute of data, so it will not report anything for the
2026-01-01 sample data above. To see anomalies for that sample, replay the detector over it
(use your project id, e.g. `$project[0].id` from the snippet above):

```powershell
npm run detect:replay -w apps/api -- --project $project[0].id
```

Detector thresholds are environment variables (see `.env.example`): `RATE_Z_THRESHOLD`,
`RATE_MIN_COUNT`, `RATE_MIN_HISTORY_MINUTES`, `RATE_EWMA_ALPHA`, `RATE_LOOKBACK_MINUTES`,
`SPIKE_MERGE_GAP_MINUTES`, `NEW_TEMPLATE_WINDOW_MINUTES`, `SERVICE_WARMUP_MINUTES`,
`WORKER_INTERVAL_MS`.

### Alerts, incidents and summaries (Phases 4-5)

The same worker also evaluates alert rules, embeds templates and groups anomalies into incidents.
Create rules on the **Alerts** page; open an incident on the **Incidents** page to see similar past
incidents and to write a summary. `detect:replay` runs all of these over old data too.

**Embeddings.** By default the worker uses all-MiniLM-L6-v2, downloaded once (about 23 MB) from
Hugging Face. Without internet on the first run it logs a warning and uses the hashing embedder.
To skip the model entirely: `$env:EMBEDDING_PROVIDER = "hashing"`.

**Local LLM for summaries (optional).** Install Ollama and pull a small model:

```powershell
winget install Ollama.Ollama
ollama pull llama3.2:3b          # or qwen2.5:3b; then set OLLAMA_MODEL in .env
```

With Ollama running, **Write summary** on an incident asks the model. Without it (or with
`SUMMARY_LLM_ENABLED=false`) you get a statistical summary that cites the same lines, and the page
says why.

### Measuring the AI parts

```powershell
npm run eval -w apps/api                                        # uses your .env settings
npm run eval -w apps/api -- --embedder hashing --llm off        # no models at all
npm run eval -w apps/api -- --out docs/eval.md                  # also write the report
```

It ingests a synthetic run (each incident cause twice) into a throwaway project, replays the worker,
and prints detection, similar-incident hit@1 / MRR and summary citation validity, then deletes the
project. `docs/eval.md` is a run with the hashing embedder and the LLM off; a run with MiniLM and
Ollama has not been recorded yet.

### Search syntax

```text
timeout                      a word (whole words only, case-insensitive)
"disk full"                  an exact phrase
-retry                       exclude a word (also -"a phrase")
level:error  service:api     filters; repeat level: or service: to match either
from:15m  to:2024-05-01      time bounds: ISO-8601 (UTC) or 30s / 15m / 2h / 7d before now;
                             from is inclusive, to is exclusive, ranges are capped at 30 days
```

Example: `level:error service:payments timeout -retry from:1h`.

## Known limitations

- **Search matches whole words only.** It uses Postgres full-text search with the `simple`
  configuration: no stemming and no substring, partial-word or typo-tolerant matching. `timeo`
  will not find `timeout`, and `timeout` will not find `timeouts`.
- Punctuation is treated as a word separator, so `user_id=42` searches for the words `user_id`
  and `42`.

- **Templates are approximate.** Drain groups by word count and first word; a variable first word
  (`alice logged in`) makes one template per distinct word. See docs/design-decisions.md.
- **Ingest is slower with template mining** than before Phase 3 (measured in docs/performance.md),
  and the template parser lives in the memory of a single API process.
- **Anomaly detection sees messages and their rates only.** A latency increase that does not change
  any message is not detected. Late-arriving events and worker downtime are not re-evaluated.
- The anomaly evaluation uses loggen's synthetic incidents (large and clean); it does not show how the
  detector behaves on real traffic.
- **Alerts are stored and shown, not sent.** There are no email, Slack or webhook notifications.
- **Incidents group by time only**, so unrelated problems at the same moment share an incident.
- **Summary citations are checked for existence, not meaning.** A claim must cite a line the model
  was shown, but code does not prove the line supports the sentence; the UI shows the cited lines
  under each claim for that reason.
- **No measured LLM or MiniLM results yet.** The recorded eval used the hashing embedder and no LLM.

## License

[MIT](LICENSE)
