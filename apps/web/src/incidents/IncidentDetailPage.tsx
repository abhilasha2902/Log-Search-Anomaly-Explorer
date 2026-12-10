import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError, api, type IncidentSummary } from "../api/client.ts";
import { useApi } from "../api/useApi.ts";
import { formatTs } from "../explorer/format.ts";
import { AppShell } from "../layout/AppShell.tsx";

export function IncidentDetailPage() {
  const { incidentId = "" } = useParams();
  return (
    <AppShell title="Incident">
      {({ projectId }) => <IncidentDetail projectId={projectId} incidentId={incidentId} />}
    </AppShell>
  );
}

const FALLBACK_REASON: Record<string, string> = {
  llm_disabled: "the LLM is turned off",
  llm_unreachable: "Ollama did not answer",
  not_json: "the model's answer was not valid JSON",
  wrong_shape: "the model's answer had the wrong structure",
  no_valid_claims: "none of the model's claims cited a real log line",
};

function IncidentDetail({ projectId, incidentId }: { projectId: string; incidentId: string }) {
  const key = `${projectId}:${incidentId}`;
  const incident = useApi(() => api.getIncident(projectId, incidentId), key);
  const link = (id: string) => ({
    pathname: `/incidents/${id}`,
    search: `?project=${encodeURIComponent(projectId)}`,
  });

  if (incident.error) {
    return (
      <p role="alert" className="error card">
        {incident.error}
      </p>
    );
  }
  if (!incident.data) return <p className="muted card">Loading…</p>;
  const data = incident.data;

  return (
    <>
      <section aria-label="What happened" className="card">
        <p>
          <Link
            to={{ pathname: "/incidents", search: `?project=${encodeURIComponent(projectId)}` }}
          >
            All incidents
          </Link>
        </p>
        <h2>
          {formatTs(data.windowStart).slice(0, 19)} – {formatTs(data.windowEnd).slice(11, 19)} UTC
        </h2>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Severity</th>
                <th scope="col">Service</th>
                <th scope="col">Template</th>
                <th scope="col">Finding</th>
              </tr>
            </thead>
            <tbody>
              {data.anomalies.map((a) => (
                <tr key={a.id}>
                  <td>
                    <span className={`sev-badge sev-${a.severity}`}>{a.severity}</span>
                  </td>
                  <td>{a.template.service}</td>
                  <td>
                    <code>{a.template.template}</code>
                  </td>
                  <td>
                    {a.type === "rate_spike"
                      ? `${a.score.toFixed(1)} standard deviations above normal`
                      : "first seen"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <Summary projectId={projectId} incidentId={incidentId} />

      <section aria-label="Similar past incidents" className="card">
        <h2>Similar past incidents</h2>
        {data.similar.length === 0 ? (
          <p className="muted">
            {data.embeddingModel
              ? "No earlier incident in this project to compare with."
              : "This incident has no embedding yet; the worker adds one on its next run."}
          </p>
        ) : (
          <ol>
            {data.similar.map((s) => (
              <li key={s.id}>
                <Link to={link(s.id)}>{formatTs(s.windowStart).slice(0, 16)} UTC</Link>{" "}
                <span className="muted">({Math.round(s.similarity * 100)}% similar)</span>
                <ul>
                  {s.templates.map((t) => (
                    <li key={`${t.service}|${t.template}`}>
                      {t.service}: <code>{t.template}</code>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
        {data.embeddingModel && (
          <p className="muted small">Compared with embeddings from {data.embeddingModel}.</p>
        )}
      </section>
    </>
  );
}

function Summary({ projectId, incidentId }: { projectId: string; incidentId: string }) {
  const latest = useApi(
    () =>
      api.getIncidentSummary(projectId, incidentId).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404) return null; // none written yet
        throw error;
      }),
    `${projectId}:${incidentId}`,
  );
  const [fresh, setFresh] = useState<IncidentSummary | null>(null);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const summary = fresh ?? latest.data;

  async function write() {
    setWriting(true);
    setError(null);
    try {
      setFresh(await api.createIncidentSummary(projectId, incidentId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not write a summary.");
    } finally {
      setWriting(false);
    }
  }

  return (
    <section aria-label="Summary" className="card">
      <div className="section-head">
        <h2>Summary</h2>
        <button type="button" className="primary" disabled={writing} onClick={() => void write()}>
          {writing ? "Writing…" : summary ? "Write again" : "Write summary"}
        </button>
      </div>
      {(error ?? latest.error) && (
        <p role="alert" className="error">
          {error ?? latest.error}
        </p>
      )}
      {!summary && !latest.loading && (
        <p className="muted">
          No summary yet. A local LLM (Ollama) writes it from the log lines below the findings;
          every sentence must cite those lines, or it is removed.
        </p>
      )}
      {summary && (
        <>
          <p>
            <strong>{summary.headline}</strong>
          </p>
          <ol className="claims">
            {summary.claims.map((claim, i) => (
              <li key={i}>
                {claim.text}
                <ul className="citations" aria-label="Cited log lines">
                  {claim.citations.map((id) => {
                    const line = summary.lines[id];
                    return (
                      <li key={id} className="mono small">
                        [{id}]{" "}
                        {line
                          ? `${formatTs(line.ts).slice(11, 19)} ${line.service} ${line.level.toUpperCase()} ${line.message}`
                          : "(line no longer stored)"}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ol>
          <p className="muted small">
            {summary.source === "llm"
              ? `Written by ${summary.model ?? "the LLM"}${
                  summary.droppedClaims > 0
                    ? `; ${summary.droppedClaims} claim(s) removed because they cited no real line`
                    : ""
                }.`
              : `Statistical summary, because ${
                  FALLBACK_REASON[summary.fallbackReason ?? ""] ?? "the LLM was not used"
                }.`}
          </p>
        </>
      )}
    </section>
  );
}
