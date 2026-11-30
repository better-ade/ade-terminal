import { describe, it, expect, beforeEach } from "vitest";
import { buildLanes, useFleetStore } from "../fleetStore";

const spawn = { kind: "Spawn" as const, id: "toolu_s", agent_type: "qa", description: "check",
                model: "sonnet", started_at: "2026-11-30T10:00:00.000Z" };

describe("fv_lane_detail: a sub-agent's current step from the watcher", () => {
  beforeEach(() => useFleetStore.getState().reset());

  it("puts the latest step on the record and its lane, by the spawning call", () => {
    const apply = useFleetStore.getState().applyEvent;
    apply(spawn, "/proj");
    apply({ kind: "Step", id: "toolu_s", agent_id: "a1", step: { tool: "Read", summary: "src/App.tsx" } }, "/proj");
    apply({ kind: "Step", id: "toolu_s", agent_id: "a1", step: { tool: "Bash", summary: "npm test" } }, "/proj");
    const rec = useFleetStore.getState().subagents[0];
    expect(rec.step).toEqual({ tool: "Bash", summary: "npm test" });
    expect(buildLanes([], [rec], {})[0].step).toEqual({ tool: "Bash", summary: "npm test" });
  });

  it("matches by agent id when the spawning call is unknown", () => {
    const apply = useFleetStore.getState().applyEvent;
    apply(spawn, "/proj");
    apply({ kind: "Launched", id: "toolu_s", agent_id: "a1" }, "/proj");
    apply({ kind: "Step", id: "", agent_id: "a1", step: { tool: "Grep", summary: "src" } }, "/proj");
    expect(useFleetStore.getState().subagents[0].step).toEqual({ tool: "Grep", summary: "src" });
  });

  it("ignores a step for a sub-agent it has no spawn for, and a lane with none shows none", () => {
    const apply = useFleetStore.getState().applyEvent;
    apply(spawn, "/proj");
    const before = useFleetStore.getState().subagents;
    apply({ kind: "Step", id: "toolu_other", agent_id: "zz", step: { tool: "Read", summary: "x" } }, "/proj");
    expect(useFleetStore.getState().subagents).toBe(before);
    expect(buildLanes([], before, {})[0].step).toBeNull();
  });
});
