import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import FleetTimeline from "../FleetTimeline";
import type { FleetLane } from "../../../stores/fleetStore";

function lane(over: Partial<FleetLane> = {}): FleetLane {
  return {
    id: "sub:toolu_s", kind: "subagent", parentId: null, tabId: null, tabName: null,
    paneId: null, cwd: "/proj", label: "qa", detail: "check the build", provider: null,
    model: "sonnet", roleId: "qa", startTime: 0, endTime: null, status: "running",
    costCents: 123, tokens: { input: 12_000, output: 3_400 },
    step: { tool: "Bash", summary: "npm test" }, ...over,
  };
}

describe("fv_lane_detail: a lane in the detailed view", () => {
  it("shows its role, model, elapsed time, tokens, cost and current step", () => {
    render(<FleetTimeline lanes={[lane()]} from={0} to={125_000} detailed />);
    const d = screen.getByTestId("lane-detail");
    expect(within(d).getByTestId("lane-role").textContent).toBe("QA");
    expect(within(d).getByTestId("lane-model").textContent).toBe("sonnet");
    expect(within(d).getByTestId("lane-elapsed").textContent).toBe("2m 05s");
    expect(within(d).getByTestId("lane-tokens").textContent).toBe("12k in · 3k out");
    expect(within(d).getByTestId("lane-cost").textContent).toBe("$1.23");
    const step = within(d).getByTestId("lane-step");
    expect(step.textContent).toBe("Bash npm test");
    expect(step.getAttribute("title")).toBe("Bash npm test");
  });

  it("measures a finished lane to its end, not to now", () => {
    render(<FleetTimeline lanes={[lane({ endTime: 3_600_000 + 60_000, status: "completed" })]}
                          from={0} to={9_000_000} detailed />);
    expect(screen.getByTestId("lane-elapsed").textContent).toBe("1h 01m");
  });

  it("shows no step for a lane with none yet, and nothing it does not know", () => {
    render(<FleetTimeline lanes={[lane({ step: null, roleId: null, model: null, tokens: null, costCents: null })]}
                          from={0} to={5_000} detailed />);
    const d = screen.getByTestId("lane-detail");
    expect(within(d).queryByTestId("lane-step")).toBeNull();
    expect(within(d).queryByTestId("lane-role")).toBeNull();
    expect(within(d).queryByTestId("lane-model")).toBeNull();
    expect(within(d).queryByTestId("lane-tokens")).toBeNull();
    expect(within(d).queryByTestId("lane-cost")).toBeNull();
    expect(within(d).getByTestId("lane-elapsed").textContent).toBe("5s");
    expect(d.textContent).not.toMatch(/undefined|null|NaN|error/i);
  });

  it("shows the step only while the lane runs", () => {
    render(<FleetTimeline lanes={[lane({ endTime: 4_000, status: "completed" })]} from={0} to={5_000} detailed />);
    expect(screen.queryByTestId("lane-step")).toBeNull();
  });

  it("a step with no summary shows the tool alone", () => {
    render(<FleetTimeline lanes={[lane({ step: { tool: "mcp__mail__send", summary: "" } })]}
                          from={0} to={5_000} detailed />);
    expect(screen.getByTestId("lane-step").textContent).toBe("mcp__mail__send");
  });

  it("is not shown outside the detailed view", () => {
    render(<FleetTimeline lanes={[lane()]} from={0} to={5_000} />);
    expect(screen.queryByTestId("lane-detail")).toBeNull();
  });
});
