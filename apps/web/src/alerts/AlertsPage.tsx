import { useState, type FormEvent } from "react";
import { api, type AlertRuleInput } from "../api/client.ts";
import { useApi } from "../api/useApi.ts";
import { formatTs } from "../explorer/format.ts";
import { AppShell } from "../layout/AppShell.tsx";

export function AlertsPage() {
  return <AppShell title="Alerts">{({ projectId }) => <Alerts projectId={projectId} />}</AppShell>;
}

const EMPTY: AlertRuleInput = {
  name: "",
  query: "level:error",
  threshold: 10,
  windowMinutes: 5,
  cooldownMinutes: 15,
};

function Alerts({ projectId }: { projectId: string }) {
  const rules = useApi(() => api.listAlertRules(projectId), `rules:${projectId}`);
  const events = useApi(() => api.listAlertEvents(projectId), `events:${projectId}`);
  const [form, setForm] = useState<AlertRuleInput>(EMPTY);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      await api.createAlertRule(projectId, form);
      setForm(EMPTY);
      rules.reload();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Could not save the rule.");
    } finally {
      setSaving(false);
    }
  }

  async function toggle(id: string, enabled: boolean) {
    await api.updateAlertRule(projectId, id, { enabled });
    rules.reload();
  }

  async function remove(id: string) {
    await api.deleteAlertRule(projectId, id);
    rules.reload();
  }

  const set = <K extends keyof AlertRuleInput>(key: K, value: AlertRuleInput[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  return (
    <>
      <form className="card toolbar" aria-label="New alert rule" onSubmit={(e) => void onSubmit(e)}>
        <label>
          Name
          <input required value={form.name} onChange={(e) => set("name", e.target.value)} />
        </label>
        <label className="grow">
          Matching logs (search syntax)
          <input
            required
            className="mono"
            value={form.query}
            onChange={(e) => set("query", e.target.value)}
          />
        </label>
        <label>
          At least
          <input
            type="number"
            min={1}
            required
            value={form.threshold}
            onChange={(e) => set("threshold", Number(e.target.value))}
          />
        </label>
        <label>
          In (minutes)
          <input
            type="number"
            min={1}
            max={1440}
            required
            value={form.windowMinutes}
            onChange={(e) => set("windowMinutes", Number(e.target.value))}
          />
        </label>
        <label>
          Quiet for (minutes)
          <input
            type="number"
            min={0}
            max={1440}
            required
            value={form.cooldownMinutes}
            onChange={(e) => set("cooldownMinutes", Number(e.target.value))}
          />
        </label>
        <button type="submit" className="primary" disabled={saving}>
          Add rule
        </button>
        {formError && (
          <p role="alert" className="error">
            {formError}
          </p>
        )}
        <p className="muted small grow">
          A rule fires when at least that many matching lines arrived in the window, then stays
          quiet for the cool-down. The worker checks every rule once a minute.
        </p>
      </form>

      <section aria-label="Alert rules" className="card">
        <h2>Rules</h2>
        {rules.error && (
          <p role="alert" className="error">
            {rules.error}
          </p>
        )}
        {rules.data?.items.length === 0 && <p className="muted">No rules yet.</p>}
        {rules.data && rules.data.items.length > 0 && (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Condition</th>
                  <th scope="col">Last fired (UTC)</th>
                  <th scope="col">Enabled</th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rules.data.items.map((rule) => (
                  <tr key={rule.id}>
                    <td>{rule.name}</td>
                    <td>
                      <code>{rule.query || "(all lines)"}</code> ≥ {rule.threshold} in{" "}
                      {rule.windowMinutes} min
                    </td>
                    <td className="nowrap">
                      {rule.lastFiredAt ? formatTs(rule.lastFiredAt).slice(0, 19) : "never"}
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Enable ${rule.name}`}
                        checked={rule.enabled}
                        onChange={(e) => void toggle(rule.id, e.target.checked)}
                      />
                    </td>
                    <td>
                      <button type="button" onClick={() => void remove(rule.id)}>
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-label="Recent alerts" className="card">
        <h2>Recent alerts</h2>
        {events.error && (
          <p role="alert" className="error">
            {events.error}
          </p>
        )}
        {events.data?.items.length === 0 && (
          <p className="muted">Nothing has fired. Is the worker running?</p>
        )}
        {events.data && events.data.items.length > 0 && (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Fired (UTC)</th>
                  <th scope="col">Rule</th>
                  <th scope="col">Lines in window</th>
                  <th scope="col">Window</th>
                </tr>
              </thead>
              <tbody>
                {events.data.items.map((event) => (
                  <tr key={event.id}>
                    <td className="nowrap">{formatTs(event.firedAt).slice(0, 19)}</td>
                    <td>{event.ruleName}</td>
                    <td>
                      {event.count} (threshold {event.threshold})
                    </td>
                    <td className="nowrap">
                      {formatTs(event.windowStart).slice(11, 19)} –{" "}
                      {formatTs(event.windowEnd).slice(11, 19)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
