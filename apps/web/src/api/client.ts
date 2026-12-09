export const API_BASE = "/api";

export interface User {
  id: string;
}

export interface Project {
  id: string;
  name: string;
  created_at: string;
}

export type Level = "debug" | "info" | "warn" | "error";

export interface LogItem {
  id: string;
  ts: string;
  service: string;
  level: Level;
  message: string;
  attrs: Record<string, unknown>;
}

export interface LogsPage {
  items: LogItem[];
  nextCursor: string | null;
}

/** The filters shared by the logs list (and later the chart); all are optional strings. */
export interface SearchFilters {
  q?: string;
  level?: string;
  service?: string;
  from?: string;
  to?: string;
}

export interface TimeseriesBucket {
  /** Start of the minute, e.g. "2024-05-01T10:03:00Z". Minutes with no events are omitted. */
  t: string;
  count: number;
}

export interface Timeseries {
  from: string;
  to: string;
  buckets: TimeseriesBucket[];
}

export interface TemplateSample {
  id: string;
  ts: string;
  level: Level;
  message: string;
}

export interface TemplateItem {
  id: string;
  service: string;
  template: string;
  firstSeen: string;
  lastSeen: string;
  totalCount: number;
  /** Events per minute over `window`, oldest first. */
  sparkline: number[];
  samples: TemplateSample[];
}

export interface TemplatesResponse {
  /** The sparkline window; null when the project has no templates yet. */
  window: { start: string; end: string; minutes: number } | null;
  items: TemplateItem[];
}

export interface TemplateFilters {
  service?: string;
  sort?: "count" | "recent";
  minutes?: number;
}

export type AnomalyType = "new_template" | "rate_spike";
export type Severity = "low" | "medium" | "high";

export interface AnomalyItem {
  id: string;
  type: AnomalyType;
  severity: Severity;
  /** For a rate spike: standard deviations above normal. Always 1 for a new template. */
  score: number;
  detectedAt: string;
  windowStart: string;
  windowEnd: string;
  template: { id: string; service: string; template: string };
}

export interface AnomalyFilters {
  type?: AnomalyType;
  from?: string;
  to?: string;
  limit?: number;
}

export interface AlertRule {
  id: string;
  name: string;
  /** Same syntax as the explorer search box, without from:/to:. */
  query: string;
  threshold: number;
  windowMinutes: number;
  cooldownMinutes: number;
  enabled: boolean;
  createdAt: string;
  lastFiredAt?: string | null;
}

export type AlertRuleInput = Pick<
  AlertRule,
  "name" | "query" | "threshold" | "windowMinutes" | "cooldownMinutes"
> & { enabled?: boolean };

export interface AlertEvent {
  id: string;
  ruleId: string;
  ruleName: string;
  query: string;
  count: number;
  threshold: number;
  firedAt: string;
  windowStart: string;
  windowEnd: string;
}

export interface IncidentListItem {
  id: string;
  windowStart: string;
  windowEnd: string;
  hasEmbedding: boolean;
  anomalyCount: number;
  maxSpikeScore: number;
  services: string[];
  summarySource: "llm" | "fallback" | null;
}

export interface SimilarIncident {
  id: string;
  windowStart: string;
  windowEnd: string;
  similarity: number;
  templates: { service: string; template: string }[];
}

export interface IncidentDetail {
  id: string;
  windowStart: string;
  windowEnd: string;
  embeddingModel: string | null;
  anomalies: AnomalyItem[];
  similar: SimilarIncident[];
}

export interface IncidentSummary {
  id: string;
  incidentId: string;
  source: "llm" | "fallback";
  model: string | null;
  headline: string;
  claims: { text: string; citations: string[] }[];
  lines: Record<string, { ts: string; service: string; level: Level; message: string }>;
  droppedClaims: number;
  fallbackReason: string | null;
  createdAt: string;
}

export class ApiError extends Error {
  status: number;
  body: unknown;

  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

let unauthorizedHandler: (() => void) | null = null;

/** The auth provider registers this so any 401 sends the user back to the login page. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function errorMessage(status: number, body: unknown): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    if (typeof record.message === "string") return record.message;
    if (typeof record.error === "string") return record.error;
  }
  return `Request failed (${status})`;
}

async function request<T>(
  path: string,
  init: NonNullable<Parameters<typeof fetch>[1]> = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!response.ok) {
    if (response.status === 401) unauthorizedHandler?.();
    throw new ApiError(response.status, errorMessage(response.status, body), body);
  }
  return body as T;
}

function toQueryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export const api = {
  me: () => request<User>("/me"),
  register: (email: string, password: string) =>
    request<User>("/auth/register", { method: "POST", body: JSON.stringify({ email, password }) }),
  login: (email: string, password: string) =>
    request<User>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  logout: () => request<{ ok: true }>("/auth/logout", { method: "POST" }),
  listProjects: () => request<Project[]>("/projects"),
  createProject: (name: string) =>
    request<Project>("/projects", { method: "POST", body: JSON.stringify({ name }) }),
  getTimeseries: (projectId: string, filters: SearchFilters) =>
    request<Timeseries>(
      `/projects/${encodeURIComponent(projectId)}/stats/timeseries${toQueryString({ ...filters })}`,
    ),
  getTemplates: (projectId: string, filters: TemplateFilters = {}) =>
    request<TemplatesResponse>(
      `/projects/${encodeURIComponent(projectId)}/templates${toQueryString({ ...filters })}`,
    ),
  getTemplateEvents: (projectId: string, templateId: string, cursor?: string, limit?: number) =>
    request<LogsPage>(
      `/projects/${encodeURIComponent(projectId)}/templates/${encodeURIComponent(templateId)}/events${toQueryString({ cursor, limit })}`,
    ),
  getAnomalies: (projectId: string, filters: AnomalyFilters = {}) =>
    request<{ items: AnomalyItem[] }>(
      `/projects/${encodeURIComponent(projectId)}/anomalies${toQueryString({ ...filters })}`,
    ),
  listAlertRules: (projectId: string) =>
    request<{ items: AlertRule[] }>(`/projects/${encodeURIComponent(projectId)}/alert-rules`),
  createAlertRule: (projectId: string, rule: AlertRuleInput) =>
    request<AlertRule>(`/projects/${encodeURIComponent(projectId)}/alert-rules`, {
      method: "POST",
      body: JSON.stringify(rule),
    }),
  updateAlertRule: (projectId: string, ruleId: string, patch: Partial<AlertRuleInput>) =>
    request<AlertRule>(
      `/projects/${encodeURIComponent(projectId)}/alert-rules/${encodeURIComponent(ruleId)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    ),
  deleteAlertRule: (projectId: string, ruleId: string) =>
    request<null>(
      `/projects/${encodeURIComponent(projectId)}/alert-rules/${encodeURIComponent(ruleId)}`,
      { method: "DELETE" },
    ),
  listAlertEvents: (projectId: string) =>
    request<{ items: AlertEvent[] }>(`/projects/${encodeURIComponent(projectId)}/alert-events`),
  listIncidents: (projectId: string) =>
    request<{ items: IncidentListItem[] }>(`/projects/${encodeURIComponent(projectId)}/incidents`),
  getIncident: (projectId: string, incidentId: string) =>
    request<IncidentDetail>(
      `/projects/${encodeURIComponent(projectId)}/incidents/${encodeURIComponent(incidentId)}`,
    ),
  getIncidentSummary: (projectId: string, incidentId: string) =>
    request<IncidentSummary>(
      `/projects/${encodeURIComponent(projectId)}/incidents/${encodeURIComponent(incidentId)}/summary`,
    ),
  createIncidentSummary: (projectId: string, incidentId: string) =>
    request<IncidentSummary>(
      `/projects/${encodeURIComponent(projectId)}/incidents/${encodeURIComponent(incidentId)}/summary`,
      { method: "POST" },
    ),
  getLogs: (projectId: string, filters: SearchFilters, cursor?: string, limit?: number) =>
    request<LogsPage>(
      `/projects/${encodeURIComponent(projectId)}/logs${toQueryString({ ...filters, cursor, limit })}`,
    ),
};
