import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, act, fireEvent, cleanup } from "@testing-library/react";

/**
 * Story CT11: the divider between the trail's file tree and the file view
 * (`_bmad-output/initiative-light-db-source/CT11-drag-the-trail-divider.md`).
 * Each test is one acceptance criterion, named as the story names it;
 * ts_budget's gate is `npm run perf:check`, its static half is here.
 *
 * jsdom has no layout and no container queries. The tab's size is mocked
 * (getBoundingClientRect), and the stacked layout is the tab's computed
 * `flex-direction: column`, set inline here as the panel's container query
 * (`CodeTrail.css`, `@container ct-panel (max-width: 700px)`) sets it in the app.
 */

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    switch (cmd) {
      case "trail_open":
        return { own: { root: "/a", name: "a", branch: "main" }, repos: [], skipped: [], overflow: [], added: [], addedMissing: [] };
      case "changes_status": return { root: "/a", name: "a", branch: "main", files: [] };
      case "changes_ignored": return [];
      case "watch_directory": return 1;
      default: return null;
    }
  }),
  Channel: class { onmessage = null; },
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

import CodeTrailTab from "../CodeTrailTab";
import { TRAIL_SPLIT_KEY, TRAIL_WIDTH_KEY } from "../../../lib/codeTrail";
import { LIST_MIN_PX, DIFF_MIN_PX } from "../../../lib/changes";
import { isPersistedKey } from "../../../lib/persistence";

const REPO = resolve(__dirname, "../../../..");
const CSS = readFileSync(resolve(REPO, "src/components/codetrail/CodeTrail.css"), "utf8");
/** The docked panel's query: always true there (story CT17; it held at 700 px or less before). */
const PANEL_QUERY = "@container ct-panel (min-width: 0px)";
const STACKED_CSS = CSS.slice(CSS.indexOf(PANEL_QUERY));
const SIDE_CSS = CSS.slice(0, CSS.indexOf(PANEL_QUERY));

/** The tab's size, and the Trace column's (none unless a test gives it one). */
let size = { width: 1000, height: 800 };
let trace = { width: 0, height: 0 };
const realRect = Element.prototype.getBoundingClientRect;
const box = (width: number, height: number) =>
  ({ x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON() {} }) as DOMRect;

beforeEach(() => {
  localStorage.clear();
  size = { width: 1000, height: 800 };
  trace = { width: 0, height: 0 };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.classList.contains("ct-tab")) return box(size.width, size.height);
    if (this.classList.contains("ct-trace")) return box(trace.width, trace.height);
    return realRect.call(this);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
});

const tab = () => document.querySelector(".ct-tab") as HTMLElement;
const side = () => document.querySelector(".ct-tab__side") as HTMLElement;
const main = () => document.querySelector(".ct-tab__main") as HTMLElement;
const divider = () => screen.getByRole("separator", { name: "Resize the file tree" });
/** The tree's width side by side, and its height stacked. */
const widthPx = () => parseFloat(side().style.getPropertyValue("--ct-side-w"));
const heightPx = () => parseFloat(side().style.getPropertyValue("--ct-side-h"));

async function open(tabId = "t1") {
  const utils = render(<CodeTrailTab tabId={tabId} folder="/a" />);
  await screen.findByRole("treeitem", { name: "a" });
  return utils;
}

/** What the docked panel's container query does: the tab becomes a column. */
function stack(on = true) {
  act(() => {
    tab().style.flexDirection = on ? "column" : "";
    window.dispatchEvent(new Event("resize"));
  });
}

function resize(next: Partial<typeof size> = {}) {
  size = { ...size, ...next };
  act(() => { window.dispatchEvent(new Event("resize")); });
}

function dragX(from: number, to: number) {
  fireEvent.mouseDown(divider(), { clientX: from });
  fireEvent.mouseMove(document, { clientX: to });
  fireEvent.mouseUp(document);
}

function dragY(from: number, to: number) {
  fireEvent.mouseDown(divider(), { clientY: from });
  fireEvent.mouseMove(document, { clientY: to });
  fireEvent.mouseUp(document);
}

describe("CT17: the docked Code trail is always stacked", () => {
  it("ct17_stacked_any_width: the panel's query has no width limit and makes the tab a column", () => {
    expect(CSS.indexOf(PANEL_QUERY)).toBeGreaterThan(-1);
    expect(STACKED_CSS).toMatch(/^@container ct-panel \(min-width: 0px\) \{\s*\.ct-tab \{ flex-direction: column; \}/);
    expect(CSS).not.toMatch(/@container ct-panel \(max-width/);
  });

  it("ct17_tab_side_by_side: outside the panel's query the tab is not a column (the Code trail tab stays side by side)", () => {
    expect(SIDE_CSS).toMatch(/\.ct-tab \{ display: flex;/);
    expect(SIDE_CSS).not.toMatch(/\.ct-tab \{[^}]*flex-direction: column/);
  });
});

describe("CT11: the divider between the trail's file tree and the file view", () => {
  it("ts_drag_stacked: stacked, dragging down makes the tree taller and the file view shorter; up does the reverse", async () => {
    size = { width: 600, height: 800 };
    await open();
    stack();
    expect(divider().getAttribute("aria-orientation")).toBe("horizontal");
    expect(heightPx()).toBe(320); // 40% of 800, today's cap
    dragY(300, 350);
    expect(heightPx()).toBe(370);
    expect(divider().getAttribute("aria-valuenow")).toBe(String(Math.round((370 / 800) * 100)));
    dragY(300, 200);
    expect(heightPx()).toBe(270);
    // The file view takes the rest: it has no size of its own, and no width is set on the tree.
    expect(main().style.height).toBe("");
    expect(side().style.getPropertyValue("--ct-side-w")).toBe("");
    // The panel's container query reads the height, and the divider is a row-resize strip there.
    expect(STACKED_CSS).toMatch(/\.ct-tab__side \{[^}]*height: var\(--ct-side-h, auto\)/);
    expect(STACKED_CSS).toMatch(/\.ct-tab__split \{[^}]*cursor: row-resize/);
  });

  it("ts_drag_side: side by side, dragging right makes the tree wider, and left narrower", async () => {
    await open();
    expect(divider().getAttribute("aria-orientation")).toBe("vertical");
    expect(widthPx()).toBe(300); // today's width
    dragX(300, 380);
    expect(widthPx()).toBe(380);
    expect(divider().getAttribute("aria-valuenow")).toBe(String(Math.round((380 / 1000) * 100)));
    dragX(300, 200);
    expect(widthPx()).toBe(280);
    expect(main().style.width).toBe("");
    expect(side().style.getPropertyValue("--ct-side-h")).toBe("");
    expect(SIDE_CSS).toMatch(/\.ct-tab__side \{[^}]*width: var\(--ct-side-w, 300px\)/);
    expect(SIDE_CSS).toMatch(/\.ct-tab__split \{[^}]*cursor: col-resize/);
  });

  it("ts_limits: the tree stays at least 96 px and the file view at least 160 px; shrinking keeps the file view's minimum", async () => {
    expect(LIST_MIN_PX).toBe(96);
    expect(DIFF_MIN_PX).toBe(160);
    await open();

    // Side by side.
    dragX(300, -5000);
    expect(widthPx()).toBe(96);
    dragX(300, 5000);
    expect(widthPx()).toBe(1000 - 160);
    resize({ width: 500 }); // the tree gives way first
    expect(widthPx()).toBe(500 - 160);
    resize({ width: 200 }); // too small for both: the file view's minimum wins
    expect(widthPx()).toBe(40);
    resize({ width: 1000 }); // the width asked for was kept, not the clamped one
    expect(widthPx()).toBe(840);
    // Story CT12: the Trace column is there once the trail has a step (a file opened).
    fireEvent.change(screen.getByRole("combobox", { name: "Open path" }), { target: { value: "/a/x.ts" } });
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Open path" }), { key: "Enter" });
    expect(screen.getByRole("complementary", { name: "Trace column" })).toBeTruthy();
    trace = { width: 300, height: 800 }; // the Trace column's width is not the file view's
    resize();
    expect(widthPx()).toBe(1000 - 300 - 160);
    trace = { width: 0, height: 0 };

    // Stacked.
    size = { width: 600, height: 800 };
    stack();
    dragY(300, -5000);
    expect(heightPx()).toBe(96);
    dragY(300, 5000);
    expect(heightPx()).toBe(800 - 160);
    resize({ height: 400 });
    expect(heightPx()).toBe(400 - 160);
    resize({ height: 200 });
    expect(heightPx()).toBe(40);
    resize({ height: 800 }); // the fraction was kept
    expect(heightPx()).toBe(640);
    trace = { width: 600, height: 240 }; // stacked under the file view, its height isn't the file view's either
    resize();
    expect(heightPx()).toBe(800 - 240 - 160);
  });

  it("ts_persist: each value is saved under its key and restored when the panel reopens; double-click resets it", async () => {
    expect(TRAIL_SPLIT_KEY).toBe("ade-trail-side-split");
    expect(TRAIL_WIDTH_KEY).toBe("ade-trail-side-width");
    const first = await open("t1");
    dragX(300, 360);
    expect(widthPx()).toBe(360);
    expect(JSON.parse(localStorage.getItem(TRAIL_WIDTH_KEY)!)).toBe(360);
    stack();
    dragY(300, 380);
    expect(heightPx()).toBe(400);
    expect(JSON.parse(localStorage.getItem(TRAIL_SPLIT_KEY)!)).toBeCloseTo(0.5);
    expect(JSON.parse(localStorage.getItem(TRAIL_WIDTH_KEY)!)).toBe(360); // each layout keeps its own
    first.unmount();

    // Another panel: one setting for every trail.
    await open("t2");
    stack();
    expect(heightPx()).toBe(400);
    fireEvent.doubleClick(divider());
    expect(heightPx()).toBe(320);
    expect(JSON.parse(localStorage.getItem(TRAIL_SPLIT_KEY)!)).toBeCloseTo(0.4);
    stack(false);
    expect(widthPx()).toBe(360);
    fireEvent.doubleClick(divider());
    expect(widthPx()).toBe(300);
    expect(JSON.parse(localStorage.getItem(TRAIL_WIDTH_KEY)!)).toBe(300);
  });

  it("ts_persist: a stored value that is not a width or a fraction falls back to the default; both are kept with the app's settings", async () => {
    localStorage.setItem(TRAIL_WIDTH_KEY, JSON.stringify("wide"));
    localStorage.setItem(TRAIL_SPLIT_KEY, JSON.stringify(1.5));
    await open();
    expect(widthPx()).toBe(300);
    stack();
    expect(heightPx()).toBe(320);
    expect(isPersistedKey(TRAIL_WIDTH_KEY)).toBe(true);
    expect(isPersistedKey(TRAIL_SPLIT_KEY)).toBe(true);
  });

  it("ts_keyboard: the separator has its role, its orientation for the layout and a value; arrows move it, Home and End jump to the limits", async () => {
    await open();
    const d = divider();
    expect(d.tabIndex).toBe(0);
    expect(d.getAttribute("aria-orientation")).toBe("vertical");
    expect(d.getAttribute("aria-valuenow")).toBe("30"); // 300 of 1000
    fireEvent.keyDown(d, { key: "ArrowRight" });
    expect(widthPx()).toBe(316);
    fireEvent.keyDown(d, { key: "ArrowLeft" });
    fireEvent.keyDown(d, { key: "ArrowLeft" });
    expect(widthPx()).toBe(284);
    fireEvent.keyDown(d, { key: "ArrowDown" }); // not this divider's axis
    expect(widthPx()).toBe(284);
    fireEvent.keyDown(d, { key: "Home" });
    expect(widthPx()).toBe(96);
    expect(d.getAttribute("aria-valuenow")).toBe("10");
    fireEvent.keyDown(d, { key: "End" });
    expect(widthPx()).toBe(840);
    expect(JSON.parse(localStorage.getItem(TRAIL_WIDTH_KEY)!)).toBe(840);
    fireEvent.keyDown(d, { key: "ArrowRight" });
    expect(widthPx()).toBe(840);

    stack();
    expect(d.getAttribute("aria-orientation")).toBe("horizontal");
    expect(d.getAttribute("aria-valuenow")).toBe("40");
    fireEvent.keyDown(d, { key: "ArrowDown" });
    expect(heightPx()).toBe(336);
    fireEvent.keyDown(d, { key: "ArrowUp" });
    fireEvent.keyDown(d, { key: "ArrowUp" });
    expect(heightPx()).toBe(304);
    fireEvent.keyDown(d, { key: "ArrowRight" }); // not this divider's axis
    expect(heightPx()).toBe(304);
    fireEvent.keyDown(d, { key: "Home" });
    expect(heightPx()).toBe(96);
    fireEvent.keyDown(d, { key: "End" });
    expect(heightPx()).toBe(640);
    expect(JSON.parse(localStorage.getItem(TRAIL_SPLIT_KEY)!)).toBeCloseTo(640 / 800);
  });

  it("ts_drag_cleanup: mouseup, window blur and visibilitychange each end the drag and reset the body", async () => {
    await open();
    const enders: (() => void)[] = [
      () => fireEvent.mouseUp(document),
      () => fireEvent.blur(window),
      () => fireEvent(document, new Event("visibilitychange")),
    ];
    for (const layout of ["side", "stacked"] as const) {
      if (layout === "stacked") stack();
      const px = layout === "side" ? widthPx : heightPx;
      const at = (n: number) => (layout === "side" ? { clientX: n } : { clientY: n });
      for (const end of enders) {
        const before = px();
        fireEvent.mouseDown(divider(), at(300));
        expect(document.body.style.cursor).toBe(layout === "side" ? "col-resize" : "row-resize");
        expect(document.body.style.userSelect).toBe("none");
        fireEvent.mouseMove(document, at(310));
        expect(px()).toBe(before + 10);
        end();
        expect(document.body.style.cursor).toBe("");
        expect(document.body.style.userSelect).toBe("");
        fireEvent.mouseMove(document, at(400));
        expect(px()).toBe(before + 10);
      }
    }
  });

  it("ts_budget (the static half; npm run perf:check is the gate): the divider stays in Code trail's lazy code", () => {
    const budget = JSON.parse(readFileSync(resolve(REPO, "docs/perf-budget.json"), "utf8")) as { mustBeLazy: string[] };
    expect(budget.mustBeLazy).toEqual(expect.arrayContaining(["src/components/codetrail/", "src/lib/codeTrail.ts"]));
    // The startup code names the keys to save them, and imports nothing of Code trail's.
    const persistence = readFileSync(resolve(REPO, "src/lib/persistence.ts"), "utf8");
    expect(persistence).toContain('"ade-trail-side-split"');
    expect(persistence).toContain('"ade-trail-side-width"');
    expect(persistence).not.toMatch(/from "[^"]*code[tT]rail/);
  });
});
