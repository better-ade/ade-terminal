import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

/**
 * Story CT1: the Code trail tab. Each describe is one acceptance criterion,
 * named as the story names it; ct_registry_refuses, ct_read_contained,
 * ct_diff_marks and ct_read_only are in `src-tauri/src/code_trail.rs`,
 * ct_marks_to_decorations and ct_fold_ranges in `src/lib/__tests__/codeTrail.test.ts`,
 * and ct_budget is `npm run perf:check`.
 */

type Handler = (args: Record<string, unknown>) => unknown;
type Chan = { onmessage: ((e: unknown) => void) | null };
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  watches: {} as Record<string, Chan>,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (h.handlers[cmd]) return h.handlers[cmd](args);
    throw new Error(`unexpected command: ${cmd}`);
  }),
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
  },
}));
vi.mock("@monaco-editor/react", () => import("../../editor/__tests__/monacoStub"));
vi.mock("../../editor/monacoSetup", () => ({}));
vi.mock("../../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async () => null),
  serializeTerminalBuffer: vi.fn(() => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  detachInstance: vi.fn(),
}));
Element.prototype.scrollIntoView = vi.fn();

import { invoke } from "@tauri-apps/api/core";
import { stub, findMountedEditor } from "../../editor/__tests__/monacoStub";
import CodeTrailTab from "../CodeTrailTab";
import CommandPalette from "../../CommandPalette";

// CodeTrailTab loads CodeView with React.lazy. Under a loaded full `npm test`
// the first test to open a file pays the module load, past waitFor's 1 s.
// Loading it here leaves each test the work it is about (as FT1 does).
beforeAll(async () => {
  await import("../../viewer/CodeView");
});
import { OPEN_CODE_TRAIL_EVENT } from "../../../lib/codeTrailOpen";
import { useTabStore, saveSession, loadSession } from "../../../stores/tabStore";
import type { ChangedFile, Changes } from "../../../lib/changes";
import type { RelatedRepos } from "../../../lib/relatedRepos";
import { repoItem, dismissPop, clickRow } from "./tree";

const REPO = resolve(__dirname, "../../../..");
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd);
const changed = (path: string, added: number, removed: number): ChangedFile =>
  ({ path, oldPath: null, status: "M", added, removed, binary: false, mtimeMs: 1 });

const HUB: RelatedRepos = {
  own: { root: "/hub", name: "hub", branch: "main" },
  repos: [
    { root: "/code/api", name: "api", branch: "dev" },
    { root: "/code/web", name: "web", branch: "feat/x" },
  ],
  skipped: ["/code/gone"],
  overflow: ["/code/r13", "/code/r14"],
};
let status: Record<string, Changes>;

beforeEach(() => {
  stub.reset();
  h.watches = {};
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
  status = {
    "/hub": { root: "/hub", name: "hub", branch: "main", files: [changed("notes.md", 2, 1)] },
    "/code/api": { root: "/code/api", name: "api", branch: "dev", files: [changed("src/a.rs", 5, 0), changed("src/b.rs", 1, 3)] },
    "/code/web": { root: "/code/web", name: "web", branch: "feat/x", files: [] },
  };
  h.handlers = {
    trail_open: async () => HUB,
    trail_close: async () => null,
    changes_status: async ({ dir }) => status[String(dir)] ?? null,
    changes_ignored: async () => [],
    watch_directory: async ({ dir, onEvent }) => {
      h.watches[String(dir)] = onEvent as Chan;
      return Object.keys(h.watches).length;
    },
    unwatch_directory: async () => null,
    trail_read: async ({ path }) => ({
      text: "L1\nL2\nN1\nL3\n",
      marks: { added: [[3, 3]], changed: [], removedAfter: [], deleted: false },
      truncated: false,
      path,
    }),
  };
});

// Story CT5b: a repository is a treeitem of the explorer, expanded here.
const section = (name: string) => repoItem(name);
/** A repository row's name, branch (and where), and totals. */
const header = (el: HTMLElement) => {
  const row = el.querySelector(":scope > .ct-row")!;
  return [".ct-repo__title", ".ct-repo__sub", ".ct-row__meta"].map((c) => row.querySelector(c)?.textContent ?? "").join(" · ");
};
const notLive = (el: HTMLElement) => within(el.querySelector(":scope > .ct-row") as HTMLElement).queryByRole("img", { name: /not live/ });

describe("ct_tab_folder", () => {
  it("ct_tab_folder: the palette's \"Toggle Code trail\" asks for one (story CT7's label)", () => {
    const asked = vi.fn();
    window.addEventListener(OPEN_CODE_TRAIL_EVENT, asked);
    const onClose = vi.fn();
    render(<CommandPalette onClose={onClose} onToggleScratchpad={vi.fn()} onOpenAgentPicker={vi.fn()} />);
    fireEvent.click(screen.getByText("Toggle Code trail"));
    expect(asked).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalled();
    window.removeEventListener(OPEN_CODE_TRAIL_EVENT, asked);
  });

  it("ct_tab_folder: App answers the event with the docked trail's toggle (story CT7); an old saved trail tab restores with its folder", async () => {
    const app = readFileSync(resolve(REPO, "src/App.tsx"), "utf8");
    expect(app).toMatch(/addEventListener\(OPEN_CODE_TRAIL_EVENT/);
    // Story CT7: no codetrail tab is opened any more; the trail docks on the terminal tab.
    expect(app).toMatch(/const onCodeTrail = \(\) => toggleCodeTrail\(zoomedRef\.current, unzoom\)/);
    expect(app).toMatch(/activeTab\.type === "codetrail" && activeTab\.trailFolder/);

    useTabStore.getState().addCodeTrailTab("/hub/projects/app");
    await saveSession();
    useTabStore.setState({ tabs: [], activeTabId: "" });
    expect(loadSession()).toBe(true);
    const restored = useTabStore.getState().tabs.find((t) => t.type === "codetrail");
    expect(restored?.trailFolder).toBe("/hub/projects/app");
    expect(restored?.name).toBe("Trail: app");
  });

  it("ct_tab_folder: closing the tab drops its roots", async () => {
    const id = useTabStore.getState().addCodeTrailTab("/hub");
    useTabStore.getState().closeTab(id);
    await waitFor(() => expect(calls("trail_close")).toEqual([["trail_close", { tabId: id }]]));
  });
});

describe("ct_repo_sections", () => {
  it("ct_repo_sections: own repo + two ACCESS.md repos are three sections in order, with branch and totals", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await section("api");
    expect(calls("trail_open")).toEqual([["trail_open", { tabId: "t1", dir: "/hub", added: [] }]]);
    const tree = screen.getByRole("tree", { name: "Repositories" });
    const repos = Array.from(tree.querySelectorAll(":scope > [role=treeitem]")).map((r) => r.getAttribute("aria-label"));
    expect(repos).toEqual(["hub", "api", "web"]);
    await waitFor(() => expect(header(screen.getByRole("treeitem", { name: "api" }))).toBe("api · dev · +6 −3"));
    expect(header(screen.getByRole("treeitem", { name: "hub" }))).toBe("hub · main · this folder · +2 −1");
    const web = await section("web");
    await within(web).findByText("no changes");
    expect(header(web)).toBe("web · feat/x · +0 −0");
    // Every repository's status is asked for its own root.
    expect(calls("changes_status").map((c) => (c[1] as { dir: string }).dir).sort()).toEqual(["/code/api", "/code/web", "/hub"]);
  });

  it("ct_repo_sections: skipped shows \"not found\", overflow \"+N more\"", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await section("api");
    expect(screen.getByText("not found: /code/gone")).toBeTruthy();
    expect(screen.getByText("+2 more")).toBeTruthy();
  });

  it("ct_repo_sections: a section collapses", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const api = await section("api");
    await within(api).findByText("a.rs");
    expect(api.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(api);
    expect(within(api).queryByText("a.rs")).toBeNull();
    expect(api.getAttribute("aria-expanded")).toBe("false");
  });

  it("ct_repo_sections: no repository and no ACCESS.md is the empty state", async () => {
    h.handlers.trail_open = async () => ({ own: null, repos: [], skipped: [], overflow: [] });
    render(<CodeTrailTab tabId="t1" folder="/tmp/plain" />);
    await screen.findByText("Not a git repository and no ACCESS.md");
    expect(screen.queryAllByRole("treeitem")).toEqual([]);
    expect(calls("changes_status")).toEqual([]);
  });

  it("ct_repo_sections: a file opens whole, read with the tab id and its root, with its marks", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const api = await section("api");
    await clickRow(() => within(api).findByText("a.rs"));
    await waitFor(() => expect(calls("trail_read")).toEqual([["trail_read", { tabId: "t1", root: "/code/api", path: "src/a.rs" }]]));
    // In the dialog (story CT19: the tab has no file view).
    await screen.findByRole("dialog");
    await findMountedEditor();
    expect(stub.editors).toHaveLength(1);
    expect(stub.editors[0].getValue()).toBe("L1\nL2\nN1\nL3\n");
  });

  it("ct_repo_sections: a file opened that isn't changed is listed under Opened", async () => {
    h.handlers.trail_read = async () => ({ text: "x\n", marks: { added: [], changed: [], removedAfter: [], deleted: false }, truncated: false });
    render(<CodeTrailTab tabId="t-opened" folder="/hub" />);
    const api = await section("api");
    await clickRow(() => within(api).findByText("a.rs"));
    await dismissPop();
    // Committed meanwhile: no longer a change, so it moves to Opened.
    status["/code/api"] = { ...status["/code/api"], files: [changed("src/b.rs", 1, 3)] };
    h.watches["/code/api"].onmessage?.({ type: "changed", path: "/code/api/src/a.rs" });
    const opened = await within(api).findByRole("treeitem", { name: "Opened" }, { timeout: 2000 });
    await within(opened).findByText("a.rs", {}, { timeout: 2000 });
  });
});

describe("ct_live_per_repo", () => {
  it("ct_live_per_repo: a watcher event for one root refreshes only that section", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await section("web");
    await waitFor(() => expect(Object.keys(h.watches).sort()).toEqual(["/code/api", "/code/web", "/hub"]));
    // Each watch asks once more once it is up (a change between status and watch).
    await waitFor(() => expect(calls("changes_status")).toHaveLength(6), { timeout: 2000 });
    vi.mocked(invoke).mockClear();

    status["/code/web"] = { ...status["/code/web"], files: [changed("index.ts", 4, 0)] };
    h.watches["/code/web"].onmessage?.({ type: "changed", path: "/code/web/index.ts" });
    const web = await section("web");
    await within(web).findByText("index.ts", {}, { timeout: 2000 });
    expect(header(web)).toBe("web · feat/x · +4 −0");
    expect(calls("changes_status")).toEqual([["changes_status", { dir: "/code/web" }]]);
  });

  it("ct_live_per_repo: a failed watch shows \"not live\" on that section only", async () => {
    h.handlers.watch_directory = async ({ dir, onEvent }) => {
      if (dir === "/code/api") throw new Error("too many open files");
      h.watches[String(dir)] = onEvent as Chan;
      return 1;
    };
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const api = await section("api");
    await waitFor(() => expect(notLive(api)).toBeTruthy());
    expect(notLive(screen.getByRole("treeitem", { name: "web" }))).toBeNull();
  });

  it("ct_live_per_repo: an error from a running watch shows \"not live\"", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const hub = await section("hub");
    await waitFor(() => expect(h.watches["/hub"]).toBeTruthy());
    await waitFor(() => expect(within(hub).getByRole("img", { name: "live" })).toBeTruthy());
    h.watches["/hub"].onmessage?.({ type: "error" });
    await waitFor(() => expect(notLive(hub)).toBeTruthy());
  });
});

describe("ct_budget (the static half; npm run perf:check is the gate)", () => {
  it("ct_budget: the tab and its lib are in mustBeLazy, and App loads the tab and the docked trail lazily", () => {
    const budget = JSON.parse(readFileSync(resolve(REPO, "docs/perf-budget.json"), "utf8")) as { mustBeLazy: string[] };
    expect(budget.mustBeLazy).toEqual(expect.arrayContaining(["src/components/codetrail/", "src/lib/codeTrail.ts"]));
    const app = readFileSync(resolve(REPO, "src/App.tsx"), "utf8");
    expect(app).toMatch(/const CodeTrailTab = lazy\(\(\) => import\("\.\/components\/codetrail\/CodeTrailTab"\)\)/);
    expect(app).not.toMatch(/import .* from "\.\/lib\/codeTrail"/);
    // Story CT7: the frame is eager and small; the docked trail loads only when it shows.
    const frame = readFileSync(resolve(REPO, "src/components/RightPanelFrame.tsx"), "utf8");
    expect(frame).toMatch(/const TrailPanel = lazy\(\(\) => import\("\.\/codetrail\/TrailPanel"\)\)/);
    expect(frame).not.toMatch(/from "\.\/codetrail\//);
    expect(frame).not.toMatch(/lib\/codeTrail"/);
    const right = readFileSync(resolve(REPO, "src/lib/rightPanel.ts"), "utf8");
    expect(right).not.toMatch(/from "\.\/codeTrail"/);
  });
});

describe("ct5a_superseded", () => {
  it("ct5a_superseded: an open refused because a newer one registered is asked again, with no error shown", async () => {
    let n = 0;
    h.handlers.trail_open = async () => {
      if (n++ === 0) throw "Superseded by a newer trail_open";
      return HUB;
    };
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await section("api");
    expect(calls("trail_open")).toHaveLength(2);
    expect(screen.queryByText(/Can't open this folder/)).toBeNull();
  });

  it("ct5a_superseded: any other error is still shown", async () => {
    h.handlers.trail_open = async () => { throw "Not opened: /hub is home"; };
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await screen.findByText("Can't open this folder: Not opened: /hub is home");
    expect(calls("trail_open")).toHaveLength(1);
  });
});
