import { Link } from "react-router-dom";
import { api } from "../api/client.ts";
import { useApi } from "../api/useApi.ts";
import { formatTs } from "../explorer/format.ts";
import { AppShell } from "../layout/AppShell.tsx";

export function IncidentsPage() {
  return (
    <AppShell title="Incidents">{({ projectId }) => <Incidents projectId={projectId} />}</AppShell>
  );
}

const SUMMARY_LABEL = { llm: "AI summary", fallback: "Statistical summary" } as const;

function Incidents({ projectId }: { projectId: string }) {
  const incidents = useApi(() => api.listIncidents(projectId), `incidents:${projectId}`);
  return (
    <section aria-label="Incidents" className="card">
      <p className="muted small">
        An incident is a group of anomalies that happened close together. Open one to see similar
        past incidents and a summary that cites the log lines it is based on.
      </p>
      {incidents.error && (
        <p role="alert" className="error">
          {incidents.error}
        </p>
      )}
      {incidents.loading && <p className="muted">Loading…</p>}
      {incidents.data?.items.length === 0 && (
        <p className="muted">No incidents yet. Is the worker running?</p>
      )}
      {incidents.data && incidents.data.items.length > 0 && (
        <div className="table-wrap">
          <table className="data">
            <caption className="muted small">Newest first. Times are UTC.</caption>
            <thead>
              <tr>
                <th scope="col">Window</th>
                <th scope="col">Services</th>
                <th scope="col">Anomalies</th>
                <th scope="col">Summary</th>
              </tr>
            </thead>
            <tbody>
              {incidents.data.items.map((incident) => (
                <tr key={incident.id}>
                  <td className="nowrap">
                    <Link
                      to={{
                        pathname: `/incidents/${incident.id}`,
                        search: `?project=${encodeURIComponent(projectId)}`,
                      }}
                    >
                      {formatTs(incident.windowStart).slice(0, 16)} –{" "}
                      {formatTs(incident.windowEnd).slice(11, 16)}
                    </Link>
                  </td>
                  <td>{incident.services.join(", ")}</td>
                  <td>{incident.anomalyCount}</td>
                  <td>{incident.summarySource ? SUMMARY_LABEL[incident.summarySource] : "none"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
