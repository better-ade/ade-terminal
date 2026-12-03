import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import TrailPanel from "../TrailPanel";
import { keyboardClaimed, __resetKeyboardOwners } from "../../../lib/keyboardOwner";
import { useTabStore, type Pane, type PaneNode, type Tab } from "../../../stores/tabStore";

// The trail's list loads its own data; the claim and the panes it is given are all this test is about.
const given = vi.hoisted(() => ({ ptyIds: [] as (number[] | undefined)[] }));
vi.mock("../CodeTrailTab", () => ({
  default: ({ tabId, ptyIds }: { tabId: string; ptyIds?: number[] }) => {
    given.ptyIds.push(ptyIds);
    return <button>{`trail ${tabId}`}</button>;
  },
}));

afterEach(() => __resetKeyboardOwners());

describe("ct7_width_and_keys: the trail's keyboard claim (review 2026-12-03)", () => {
  it("ct7_width_and_keys: switching to another tab's trail releases the claim, even with no blur", () => {
    const { container, rerender } = render(<TrailPanel tabId="a" folder="/p/a" />);
    const panel = container.querySelector(".ct-panel") as HTMLElement;
    act(() => panel.focus());
    expect(keyboardClaimed()).toBe(true);
    // The tab switch remounts the list (keyed by tab) and drops its focused node; WebKit fires no blur.
    rerender(<TrailPanel tabId="b" folder="/p/b" />);
    expect(keyboardClaimed()).toBe(false);
  });

  it("ct7_width_and_keys: focus moving inside the panel keeps the claim", () => {
    const { container, getByRole } = render(<TrailPanel tabId="a" folder="/p/a" />);
    act(() => (container.querySelector(".ct-panel") as HTMLElement).focus());
    act(() => getByRole("button").focus());
    expect(keyboardClaimed()).toBe(true);
  });
});

describe("ct9_two_sessions_one_repo: the panel hands the trail its tab's panes", () => {
  const leaf = (id: string, ptyId: number | null): PaneNode => ({ type: "pane", pane: { id, ptyId } as Pane });
  const tabOf = (id: string, views: Record<string, PaneNode>): Tab =>
    ({
      id, name: id, viewOrder: Object.keys(views),
      views: Object.fromEntries(Object.entries(views).map(([v, root]) => [v, { id: v, name: null, spawnedBy: null, root, activePaneId: "" }])),
    }) as unknown as Tab;

  it("ct9_two_sessions_one_repo: every view's panes with a PTY, only this tab's", () => {
    given.ptyIds = [];
    useTabStore.setState({
      tabs: [
        tabOf("a", { own: { type: "split", direction: "horizontal", children: [leaf("p1", 1), leaf("p2", null)] } as PaneNode, sub: leaf("p3", 3) }),
        tabOf("b", { own: leaf("p4", 4) }),
      ],
    });
    render(<TrailPanel tabId="a" folder="/p/a" />);
    expect(given.ptyIds[given.ptyIds.length - 1]).toEqual([1, 3]);
    render(<TrailPanel tabId="b" folder="/p/b" />);
    expect(given.ptyIds[given.ptyIds.length - 1]).toEqual([4]);
  });
});
