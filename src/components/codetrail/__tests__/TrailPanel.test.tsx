import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, fireEvent, within } from "@testing-library/react";
import TrailPanel from "../TrailPanel";
import { keyboardClaimed, __resetKeyboardOwners } from "../../../lib/keyboardOwner";
import { useTabStore, type Pane, type PaneNode, type Tab } from "../../../stores/tabStore";

// The trail's list loads its own data; the claim and the panes it is given are all this test is about.
const given = vi.hoisted(() => ({
  ptyIds: [] as (number[] | undefined)[],
  repos: [] as { root: string; name: string; branch: string }[],
  invoked: [] as [string, unknown][],
  silent: [] as string[],
}));
vi.mock("../CodeTrailTab", async () => {
  const { useEffect } = await import("react");
  return {
    default: ({ tabId, ptyIds, onRepos }: { tabId: string; ptyIds?: number[]; onRepos?: (r: typeof given.repos) => void }) => {
      given.ptyIds.push(ptyIds);
      useEffect(() => { if (!given.silent.includes(tabId)) onRepos?.(given.repos); }, [onRepos, tabId]);
      return <button>{`trail ${tabId}`}</button>;
    },
  };
});
// Story PR1: the Pull requests view's only backend call here.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: unknown) => {
    given.invoked.push([cmd, args]);
    if (cmd === "pr_list") return { repo: "o/api", prs: [] };
    throw new Error(`unexpected command: ${cmd}`);
  }),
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

describe("pr1_list_session_repos: the panel's two views", () => {
  it("pr1_list_session_repos: Code trail | Pull requests; Pull requests lists the repos the trail reports, the trail stays mounted", async () => {
    given.repos = [{ root: "/code/api", name: "api", branch: "dev" }];
    given.invoked = [];
    render(<TrailPanel tabId="a" folder="/code/api" />);
    const tabs = screen.getByRole("tablist", { name: "Right panel view" });
    expect(within(tabs).getAllByRole("tab").map((t) => [t.textContent, t.getAttribute("aria-selected")]))
      .toEqual([["Code trail", "true"], ["Pull requests", "false"]]);
    expect(given.invoked).toEqual([]);
    fireEvent.click(screen.getByRole("tab", { name: "Pull requests" }));
    expect(await screen.findByRole("region", { name: "o/api" })).toBeTruthy();
    expect(given.invoked).toEqual([["pr_list", { tabId: "a", root: "/code/api" }]]);
    // Hidden, not gone: its repositories stay registered for the PR commands.
    expect(screen.getByText("trail a", { selector: "button" }).closest("[hidden]")).not.toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Code trail" }));
    expect(screen.queryByRole("region", { name: "o/api" })).toBeNull();
  });

  it("pr1_list_session_repos: after a tab switch, the list never asks for the previous tab's repositories", async () => {
    given.repos = [{ root: "/code/api", name: "api", branch: "dev" }];
    given.invoked = [];
    given.silent = ["b"];
    const { rerender } = render(<TrailPanel tabId="a" folder="/code/api" />);
    fireEvent.click(screen.getByRole("tab", { name: "Pull requests" }));
    expect(await screen.findByRole("region", { name: "o/api" })).toBeTruthy();
    // Tab b's trail has not reported its repositories yet.
    rerender(<TrailPanel tabId="b" folder="/code/web" />);
    await act(async () => {});
    expect(given.invoked.filter(([, a]) => (a as { tabId: string }).tabId === "b")).toEqual([]);
    expect(screen.getByText("No repository to list pull requests for")).toBeTruthy();
    given.silent = [];
  });
});
