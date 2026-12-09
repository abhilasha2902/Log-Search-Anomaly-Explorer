import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../api/client.ts";
import type { AlertRule } from "../api/client.ts";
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
      listAlertRules: vi.fn(),
      createAlertRule: vi.fn(),
      updateAlertRule: vi.fn(),
      deleteAlertRule: vi.fn(),
      listAlertEvents: vi.fn(),
    },
  };
});

const rule: AlertRule = {
  id: "7",
  name: "payment errors",
  query: "level:error service:payments",
  threshold: 20,
  windowMinutes: 5,
  cooldownMinutes: 15,
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastFiredAt: "2026-01-01T00:46:05.000Z",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.me).mockResolvedValue({ id: "u1" });
  vi.mocked(api.listProjects).mockResolvedValue([makeProject("p1", "demo")]);
  vi.mocked(api.listAlertRules).mockResolvedValue({ items: [rule] });
  vi.mocked(api.listAlertEvents).mockResolvedValue({
    items: [
      {
        id: "1",
        ruleId: "7",
        ruleName: "payment errors",
        query: rule.query,
        count: 31,
        threshold: 20,
        firedAt: "2026-01-01T00:46:05.000Z",
        windowStart: "2026-01-01T00:41:05.000Z",
        windowEnd: "2026-01-01T00:46:05.000Z",
      },
    ],
  });
});

describe("alerts page", () => {
  it("lists rules and recent firings", async () => {
    renderApp("/alerts");
    const rules = await screen.findByRole("region", { name: "Alert rules" });
    expect(await within(rules).findByText("payment errors")).toBeInTheDocument();
    expect(within(rules).getByText("2026-01-01 00:46:05")).toBeInTheDocument();
    const fired = screen.getByRole("region", { name: "Recent alerts" });
    expect(await within(fired).findByText("31 (threshold 20)")).toBeInTheDocument();
  });

  it("creates a rule from the form and reloads", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createAlertRule).mockResolvedValue(rule);
    renderApp("/alerts");
    await screen.findByRole("region", { name: "Alert rules" });

    await user.type(screen.getByLabelText("Name"), "db slow");
    const query = screen.getByLabelText("Matching logs (search syntax)");
    await user.clear(query);
    await user.type(query, "service:db slow");
    await user.click(screen.getByRole("button", { name: "Add rule" }));

    expect(api.createAlertRule).toHaveBeenCalledWith("p1", {
      name: "db slow",
      query: "service:db slow",
      threshold: 10,
      windowMinutes: 5,
      cooldownMinutes: 15,
    });
    expect(api.listAlertRules).toHaveBeenCalledTimes(2);
  });

  it("shows the server's validation error", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createAlertRule).mockRejectedValue(
      new ApiError(422, "an alert rule cannot use from: or to:", null),
    );
    renderApp("/alerts");
    await screen.findByRole("region", { name: "Alert rules" });
    await user.type(screen.getByLabelText("Name"), "x");
    await user.click(screen.getByRole("button", { name: "Add rule" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("cannot use from:");
  });

  it("disables and deletes a rule", async () => {
    const user = userEvent.setup();
    vi.mocked(api.updateAlertRule).mockResolvedValue({ ...rule, enabled: false });
    vi.mocked(api.deleteAlertRule).mockResolvedValue(null);
    renderApp("/alerts");
    await user.click(await screen.findByLabelText("Enable payment errors"));
    expect(api.updateAlertRule).toHaveBeenCalledWith("p1", "7", { enabled: false });
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(api.deleteAlertRule).toHaveBeenCalledWith("p1", "7");
  });
});
