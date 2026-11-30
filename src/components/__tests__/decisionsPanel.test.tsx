import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Story DQ1: decisions beside the scratchpad. One row per prompt an agent is
 * waiting on, in any tab; gone when the stream drops it; a click brings the
 * pane forward.
 */

const term = vi.hoisted(() => ({ focusActiveTerminal: vi.fn(() => true) }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class {} }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ readImage: vi.fn() }));
vi.mock("../../hooks/useTerminal", () => ({
  isPaneActive: () => false,
  destroyInstance: vi.fn(),
  paneBusy: async () => null,
  focusActiveTerminal: term.focusActiveTerminal,
}));

import Scratchpad from "../Scratchpad";
import { promptKind } from "../DecisionsPanel";
import { useAgentStatusStore } from "../../stores/agentStatusStore";
import { shownView, useTabStore, ownViewOnly, type Tab } from "../../stores/tabStore";

const one = (id: string, name: string, ptyId: number): Tab => ({
  id, name, ...ownViewOnly({ type: "pane", pane: { id: `${id}1`, ptyId } }, `${id}1`),
});

const split = (id: string, name: string, ptys: number[]): Tab => ({
  id,
  name,
  ...ownViewOnly(
    { type: "split", direction: "horizontal", children: ptys.map((p, i) => ({ type: "pane" as const, pane: { id: `${id}${i + 1}`, ptyId: p } })) },
    `${id}1`,
  ),
});

const apply = (ptyId: number, prompts: { tool: string | null; agent: string | null }[]) =>
  act(() => useAgentStatusStore.getState().apply({ ptyId, state: prompts.length ? "needsYou" : "working", prompts }));

const rows = () => within(screen.getByRole("complementary", { name: "Decisions" })).getAllByRole("button");

beforeEach(() => {
  term.focusActiveTerminal.mockClear();
  localStorage.clear();
  useAgentStatusStore.setState({ byPty: {}, promptsByPty: {} });
  useTabStore.setState({ tabs: [one("a", "api", 11), split("b", "web", [21, 22])], activeTabId: "a", closedTabs: [] });
});

describe("decisions beside the scratchpad (story DQ1)", () => {
  it("dq_rows_for_pending: one row per prompt in two tabs, with the tab, the kind and the tool", () => {
    render(<Scratchpad />);
    apply(11, [{ tool: "Bash", agent: null }]);
    apply(22, [{ tool: "AskUserQuestion", agent: null }, { tool: "Edit", agent: "ag1" }]);
    const r = rows();
    expect(r).toHaveLength(3);
    expect(r.map((b) => b.textContent)).toEqual([
      "apipermission · Bash",
      "webquestion · AskUserQuestion",
      "webpermission · Edit",
    ]);
  });

  it("dq_kind: AskUserQuestion is a question, any other tool a permission", () => {
    expect(promptKind("AskUserQuestion")).toBe("question");
    for (const t of ["Bash", "Edit", "Write", "mcp__x__y", null]) expect(promptKind(t), String(t)).toBe("permission");
  });

  it("dq_row_removed: a dropped prompt's row goes; with none left there is no panel and the body is full width", () => {
    const { container } = render(<Scratchpad />);
    apply(11, [{ tool: "Bash", agent: null }]);
    apply(21, [{ tool: "Edit", agent: null }]);
    expect(rows()).toHaveLength(2);

    apply(11, []);
    expect(rows().map((b) => b.textContent)).toEqual(["webpermission · Edit"]);

    act(() => useAgentStatusStore.getState().apply({ ptyId: 21, state: null }));
    expect(screen.queryByRole("complementary", { name: "Decisions" })).toBeNull();
    const body = container.querySelector("[data-scratchpad-body]") as HTMLElement;
    expect(body.parentElement!.children).toHaveLength(1);
    expect(body.style.flex).toMatch(/^1/);
  });

  it("dq_click_focuses: a click makes the row's tab active and focuses its pane", () => {
    render(<Scratchpad />);
    apply(22, [{ tool: "Bash", agent: null }]);
    fireEvent.click(rows()[0]);
    const s = useTabStore.getState();
    expect(s.activeTabId).toBe("b");
    expect(shownView(s.tabs.find((t) => t.id === "b")!).activePaneId).toBe("b2");
    expect(term.focusActiveTerminal).toHaveBeenCalled();
  });
});
