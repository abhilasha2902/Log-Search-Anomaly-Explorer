import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../api/client.ts";
import type { IncidentDetail, IncidentSummary } from "../api/client.ts";
import { makeProject, renderApp } from "../test/helpers.tsx";

vi.mock("../api/client.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client.ts")>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      logout: vi.fn(),
      listProjects: vi.fn(),
      createProject: vi.fn(),
      listIncidents: vi.fn(),
      getIncident: vi.fn(),
      getIncidentSummary: vi.fn(),
      createIncidentSummary: vi.fn(),
    },
  };
});

const detail: IncidentDetail = {
  id: "31",
  windowStart: "2026-01-01T01:48:00.000Z",
  windowEnd: "2026-01-01T01:54:00.000Z",
  embeddingModel: "Xenova/all-MiniLM-L6-v2",
  anomalies: [
    {
      id: "5",
      type: "rate_spike",
      severity: "high",
      score: 14.2,
      detectedAt: "2026-01-01T01:49:05.000Z",
      windowStart: "2026-01-01T01:48:00.000Z",
      windowEnd: "2026-01-01T01:54:00.000Z",
      template: {
        id: "9",
        service: "payments",
        template: "timeout calling downstream payment processor",
      },
    },
  ],
  similar: [
    {
      id: "28",
      windowStart: "2026-01-01T00:54:00.000Z",
      windowEnd: "2026-01-01T01:00:00.000Z",
      similarity: 0.97,
      templates: [
        { service: "payments", template: "timeout calling downstream payment processor" },
      ],
    },
  ],
};

const llmSummary: IncidentSummary = {
  id: "1",
  incidentId: "31",
  source: "llm",
  model: "llama3.2:3b",
  headline: "Payment processor timeouts",
  claims: [{ text: "Payments timed out from 01:48.", citations: ["1001"] }],
  lines: {
    "1001": {
      ts: "2026-01-01T01:48:01.000Z",
      service: "payments",
      level: "error",
      message: "timeout calling downstream payment processor",
    },
  },
  droppedClaims: 1,
  fallbackReason: null,
  createdAt: "2026-01-01T02:00:00.000Z",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.me).mockResolvedValue({ id: "u1" });
  vi.mocked(api.listProjects).mockResolvedValue([makeProject("p1", "demo")]);
  vi.mocked(api.getIncident).mockResolvedValue(detail);
  vi.mocked(api.getIncidentSummary).mockRejectedValue(new ApiError(404, "summary_not_found", null));
});

describe("incidents list", () => {
  it("links each incident to its page", async () => {
    vi.mocked(api.listIncidents).mockResolvedValue({
      items: [
        {
          id: "31",
          windowStart: detail.windowStart,
          windowEnd: detail.windowEnd,
          hasEmbedding: true,
          anomalyCount: 1,
          maxSpikeScore: 14.2,
          services: ["payments"],
          summarySource: null,
        },
      ],
    });
    renderApp("/incidents");
    const link = await screen.findByRole("link", { name: /2026-01-01 01:48/ });
    expect(link).toHaveAttribute("href", "/incidents/31?project=p1");
  });
});

describe("incident page", () => {
  it("shows findings and similar past incidents", async () => {
    renderApp("/incidents/31?project=p1");
    const similar = await screen.findByRole("region", { name: "Similar past incidents" });
    expect(await within(similar).findByText("(97% similar)")).toBeInTheDocument();
    expect(within(similar).getByRole("link")).toHaveAttribute("href", "/incidents/28?project=p1");
    expect(screen.getByText("14.2 standard deviations above normal")).toBeInTheDocument();
    expect(await screen.findByText(/No summary yet/)).toBeInTheDocument();
  });

  it("writes a summary and shows each claim with the log lines it cites", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createIncidentSummary).mockResolvedValue(llmSummary);
    renderApp("/incidents/31?project=p1");
    await user.click(await screen.findByRole("button", { name: "Write summary" }));

    expect(api.createIncidentSummary).toHaveBeenCalledWith("p1", "31");
    const summary = screen.getByRole("region", { name: "Summary" });
    expect(await within(summary).findByText("Payment processor timeouts")).toBeInTheDocument();
    const cited = within(summary).getByRole("list", { name: "Cited log lines" });
    expect(cited).toHaveTextContent("[1001] 01:48:01 payments ERROR timeout calling downstream");
    expect(summary).toHaveTextContent("Written by llama3.2:3b; 1 claim(s) removed");
  });

  it("explains why a statistical summary was used", async () => {
    vi.mocked(api.getIncidentSummary).mockResolvedValue({
      ...llmSummary,
      source: "fallback",
      model: null,
      fallbackReason: "llm_unreachable",
    });
    renderApp("/incidents/31?project=p1");
    expect(
      await screen.findByText("Statistical summary, because Ollama did not answer."),
    ).toBeInTheDocument();
  });
});
