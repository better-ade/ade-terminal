/**
 * Story CT13: the stacked panel keeps the open file readable. jsdom has no
 * layout and no container queries, so these read `CodeTrail.css`: its rules in
 * order, inside `@container ct-panel (min-width: 0px)` (stacked; CT17, at every width) or outside it.
 * The code area is `.ct-tab__body`, the box the file's CodeView fills.
 * ct13_clamp_keeps_code renders the tab with CT11's approach: the rects are
 * mocked, from a model of what the stacked CSS lays out.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { render, screen, act, fireEvent, cleanup } from "@testing-library/react";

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
import { DIFF_MIN_PX } from "../../../lib/changes";

const REPO = resolve(__dirname, "../../../..");
const CSS = readFileSync(resolve(REPO, "src/components/codetrail/CodeTrail.css"), "utf8");
const STACKED = "@container ct-panel (min-width: 0px)";

type Rule = { selectors: string[]; body: string; at: number; stacked: boolean };
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** The stylesheet's rules in file order; those inside the stacked container query are `stacked`. */
function parse(css: string): Rule[] {
  // Comments blanked, not cut, so `at` stays an offset in the file.
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => " ".repeat(c.length));
  const out: Rule[] = [];
  const walk = (from: number, to: number, stacked: boolean) => {
    let i = from;
    for (let open = text.indexOf("{", i); open >= 0 && open < to; open = text.indexOf("{", i)) {
      let close = open + 1;
      for (let depth = 1; depth > 0; close++) depth += text[close] === "{" ? 1 : text[close] === "}" ? -1 : 0;
      const prelude = squash(text.slice(i, open));
      if (prelude === STACKED) walk(open + 1, close - 1, true);
      else out.push({ selectors: prelude.split(/,(?![^(]*\))/).map(squash), body: squash(text.slice(open + 1, close - 1)), at: open, stacked });
      i = close;
    }
  };
  walk(0, text.length, false);
  return out;
}

function decls(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of body.split(";")) {
    const colon = d.indexOf(":");
    if (colon > 0) out.set(squash(d.slice(0, colon)), squash(d.slice(colon + 1)));
  }
  return out;
}

const RULES = parse(CSS);

/** One selector's declarations as the cascade leaves them: one specificity, so the later rule wins. */
function cascade(selector: string, stacked: boolean): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of RULES) {
    if ((stacked || !r.stacked) && r.selectors.includes(selector)) for (const [k, v] of decls(r.body)) out.set(k, v);
  }
  return out;
}

describe("ct13_rules_win", () => {
  it("every stacked rule comes after the rules outside the query that it overrides", () => {
    const classes = (sel: string): string[] => sel.match(/\.[\w-]+/g) ?? [];
    const stacked = RULES.filter((r) => r.stacked);
    expect(stacked.map((r) => r.selectors.join(", "))).toEqual(expect.arrayContaining([".ct-tab", ".ct-tab__side", ".ct-trace"]));
    const late: string[] = [];
    for (const s of stacked) {
      for (const sel of s.selectors) {
        // A base rule: one whose classes are all among this selector's, so it can set the same properties.
        const base = RULES.filter((r) => !r.stacked && r.selectors.some((b) => {
          const c = classes(b);
          return c.length > 0 && c.every((x) => classes(sel).includes(x));
        }));
        expect(base.length, `${sel} has a base rule`).toBeGreaterThan(0);
        for (const b of base) if (b.at > s.at) late.push(`${b.selectors.join(", ")} comes after the stacked ${sel}`);
      }
    }
    expect(late).toEqual([]);
  });
});

describe("ct13_file_first", () => {
  it("stacked, the Trace column gives way first: at most 30%, shrinkable, its pane with no minimum", () => {
    const trace = cascade(".ct-trace", true);
    expect(trace.get("max-height")).toBe("30%");
    expect(Number(trace.get("flex-shrink"))).toBeGreaterThan(0);
    expect(trace.get("min-height")).toBe("0");
    expect(trace.get("overflow")).toBe("auto");
    expect(parseFloat(cascade(".ct-trace__pane", true).get("min-height") ?? "0")).toBe(0);
  });

  it("stacked, the code area keeps DIFF_MIN_PX, and the file view keeps room for it", () => {
    expect(DIFF_MIN_PX).toBe(160);
    const body = cascade(".ct-tab__body", true);
    expect(body.get("min-height")).toBe(`${DIFF_MIN_PX}px`);
    // The file view's minimum is its content's (its bars and the code area), so
    // the Trace column shrinks rather than the code sliding under it...
    expect(cascade(".ct-tab__main", true).get("min-height")).toBe("auto");
    // ...and the editor's last height is no part of it, or the file could never shrink.
    expect(body.get("contain")).toBe("size");
  });

  it("side by side, none of it applies", () => {
    expect(cascade(".ct-trace", false).get("flex-shrink")).toBe("0");
    expect(cascade(".ct-trace__pane", false).get("min-height")).toBe("120px");
    expect(cascade(".ct-tab__body", false).get("min-height")).toBe("0");
    expect(cascade(".ct-tab__main", false).get("min-height")).toBe("0");
    expect(cascade(".ct-tab__body", false).has("contain")).toBe(false);
  });
});

describe("ct13_trace_width", () => {
  it("stacked, the Trace column spans the panel with no left border, over the base rule", () => {
    const trace = cascade(".ct-trace", true);
    expect(trace.get("width")).toBe("auto");
    expect(trace.get("border-left")).toBe("none");
    expect(trace.get("border-top")).toBe("1px solid var(--border)");
    expect(cascade(".ct-trace", false).get("width")).toBe("var(--ct-trace-w, 300px)");
  });
});

describe("ct13_folder_line", () => {
  it("the folder line above the tree keeps its height; the tree scrolls instead", () => {
    expect(cascade(".ct-tab__folder", false).get("flex-shrink")).toBe("0");
    expect(cascade(".ct-tab__folder", true).get("flex-shrink")).toBe("0");
    expect(cascade(".ct-tab__side", true).get("overflow")).toBe("auto");
  });
});

/**
 * CT12's rules outside the container query (commit d7f908c), with CT13's one
 * change: `flex-shrink: 0;` last in `.ct-tab__folder`. Each rule is
 * `selectors { body }`, comments out and whitespace squashed, one per line.
 */
const SIDE_BY_SIDE = { rules: 189, sha256: "4005c0ea1915c290070dc24fbcd59a3a04efd7e7cb297c15a15f9b9403e3e8f4" };

describe("ct13_side_by_side_same", () => {
  it("the rules outside the container query are CT12's but for the folder line's flex-shrink", () => {
    const side = RULES.filter((r) => !r.stacked).map((r) => `${r.selectors.join(", ")} { ${r.body} }`);
    expect({ rules: side.length, sha256: createHash("sha256").update(side.join("\n")).digest("hex") }).toEqual(SIDE_BY_SIDE);
  });
});

describe("ct13_budget (the static half; npm run perf:check is the gate)", () => {
  it("the stylesheet stays in Code trail's lazy code and pulls nothing in", () => {
    const budget = JSON.parse(readFileSync(resolve(REPO, "docs/perf-budget.json"), "utf8")) as { mustBeLazy: string[] };
    expect(budget.mustBeLazy).toEqual(expect.arrayContaining(["src/components/codetrail/"]));
    const src = resolve(REPO, "src");
    const importers = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => /\.(tsx?|css)$/.test(f) && !f.includes("__tests__"))
      .filter((f) => /["'][^"']*\/CodeTrail\.css["']/.test(readFileSync(join(src, f), "utf8")));
    expect(importers.map((f) => f.split("\\").join("/"))).toEqual(["components/codetrail/CodeTrailTab.tsx"]);
    expect(CSS).not.toMatch(/@import|url\(/);
  });
});

describe("ct13_tray_visible", () => {
  it("stacked, the prompt's text has a px cap, so the file view's minimum can't push the tray out of the panel", () => {
    // The tray's own max-height (40%) is a share of the file view, which the
    // browser can't apply while it works out the file view's minimum.
    expect(cascade(".ct-prompt__text", true).get("max-height")).toMatch(/^\d+px$/);
    expect(cascade(".ct-prompt__text", false).has("max-height")).toBe(false);
  });
});

describe("ct13_trace_head", () => {
  it("stacked, the Trace header stays at the top of its column while the column scrolls, on the column's background", () => {
    const head = cascade(".ct-trace__head", true);
    expect(head.get("position")).toBe("sticky");
    expect(head.get("top")).toBe("0");
    expect(Number(head.get("z-index"))).toBeGreaterThan(0);
    expect(head.get("background")).toBe(cascade(".ct-trace", true).get("background"));
    expect(cascade(".ct-trace__head", false).has("position")).toBe(false);
  });
});

/**
 * What the stacked CSS lays out, for the mocked rects (jsdom has no layout): a
 * tab 800 px tall; the tree at `--ct-side-h` (40% unset); the file view at least
 * its bars (tools 30, file bar 26 and a prompt tray of 120) plus the code area's
 * 160; the Trace column at most 30%, giving way first. Side by side: 1000 wide,
 * the Trace column 300 wide.
 */
const TAB_H = 800;
const BARS = 30 + 26 + 120;
function stackedLayout() {
  const set = parseFloat((document.querySelector(".ct-tab__side") as HTMLElement).style.getPropertyValue("--ct-side-h"));
  const tree = Number.isNaN(set) ? 0.4 * TAB_H : set;
  const fileMin = BARS + DIFF_MIN_PX;
  const trace = Math.max(0, Math.min(0.3 * TAB_H, TAB_H - tree - fileMin));
  const main = Math.max(fileMin, TAB_H - tree - trace);
  return { tree, trace, main, body: main - BARS };
}

describe("ct13_clamp_keeps_code", () => {
  const realRect = Element.prototype.getBoundingClientRect;
  const box = (width: number, height: number) =>
    ({ x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON() {} }) as DOMRect;
  const tab = () => document.querySelector(".ct-tab") as HTMLElement;
  const divider = () => screen.getByRole("separator", { name: "Resize the file tree" });
  const stacked = () => tab().style.flexDirection === "column";

  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const l = stacked() ? stackedLayout() : { trace: 0, main: TAB_H, body: TAB_H - BARS };
      if (this.classList.contains("ct-tab")) return stacked() ? box(600, TAB_H) : box(1000, TAB_H);
      if (this.classList.contains("ct-trace")) return stacked() ? box(600, l.trace) : box(300, TAB_H);
      if (this.classList.contains("ct-tab__main")) return box(stacked() ? 600 : 1000 - 300 - 300, l.main);
      if (this.classList.contains("ct-tab__body")) return box(stacked() ? 600 : 1000 - 300 - 300, l.body);
      return realRect.call(this);
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  /** The tab with one trail step, so the Trace column is there (story CT12). */
  async function open() {
    render(<CodeTrailTab tabId="t1" folder="/a" />);
    await screen.findByRole("treeitem", { name: "a" });
    const box = screen.getByRole("combobox", { name: "Open path" });
    fireEvent.change(box, { target: { value: "/a/x.ts" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(screen.getByRole("complementary", { name: "Trace column" })).toBeTruthy();
  }
  const remeasure = () => act(() => { window.dispatchEvent(new Event("resize")); });
  /** The code area keeps DIFF_MIN_PX, and nothing runs past the tab's bottom. */
  function expectCodeKept() {
    const l = stackedLayout();
    expect(l.body).toBeGreaterThanOrEqual(DIFF_MIN_PX);
    expect(l.tree + l.trace + l.main).toBeLessThanOrEqual(TAB_H);
  }

  it("stacked, with a prompt tray, End and a drag stop with the code area at 160 px or more", async () => {
    await open();
    act(() => {
      tab().style.flexDirection = "column";
      window.dispatchEvent(new Event("resize"));
    });
    fireEvent.keyDown(divider(), { key: "End" });
    expectCodeKept();
    remeasure(); // what the ResizeObserver does once the layout moves
    expectCodeKept();

    fireEvent.keyDown(divider(), { key: "Home" });
    remeasure();
    fireEvent.mouseDown(divider(), { clientY: 300 });
    fireEvent.mouseMove(document, { clientY: 5000 });
    fireEvent.mouseUp(document);
    expectCodeKept();
    remeasure();
    expectCodeKept();
  });

  it("side by side, the clamp is CT11's: the tab's width less the Trace column's, the file view's 160 px", async () => {
    await open();
    remeasure();
    fireEvent.keyDown(divider(), { key: "End" });
    expect(parseFloat((document.querySelector(".ct-tab__side") as HTMLElement).style.getPropertyValue("--ct-side-w"))).toBe(1000 - 300 - DIFF_MIN_PX);
  });
});
