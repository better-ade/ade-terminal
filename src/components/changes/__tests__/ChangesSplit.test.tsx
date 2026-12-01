import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, fireEvent, waitFor, cleanup } from "@testing-library/react";

// Story CV6: the draggable divider between the file list and the diff.

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case "changes_status":
        return { root: "/a", name: "a", branch: "main", files: [
          { path: "keep.txt", oldPath: null, status: "M", added: 1, removed: 0, binary: false, mtimeMs: 2000 },
          { path: "other.txt", oldPath: null, status: "M", added: 1, removed: 0, binary: false, mtimeMs: 1000 },
        ] };
      case "changes_ignored": return [];
      case "changes_diff": return { original: "a\n", modified: `b ${String(args.path)}\n`, binary: false, truncated: false, lines: 1 };
      case "watch_directory": return 1;
      default: return null;
    }
  }),
  Channel: class { onmessage = null; },
}));
vi.mock("@monaco-editor/react", () => ({
  default: () => null,
  DiffEditor: () => <div data-testid="diff-editor" />,
}));
vi.mock("../../editor/monacoSetup", () => ({}));

import ChangesPanel from "../ChangesPanel";
import { CHANGES_SPLIT_KEY, LIST_MIN_PX, DIFF_MIN_PX } from "../../../lib/changes";

/** The height the list and the diff share. */
let space = 600;
const realRect = Element.prototype.getBoundingClientRect;

beforeEach(() => {
  localStorage.clear();
  space = 600;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.classList.contains("cv-split")) return { x: 0, y: 0, top: 0, left: 0, right: 400, bottom: space, width: 400, height: space, toJSON() {} } as DOMRect;
    return realRect.call(this);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
});

const list = () => screen.getByRole("list", { name: "Changed files" });
const listPx = () => parseFloat(list().style.height);
const divider = () => screen.getByRole("separator", { name: "Resize the file list" });

async function openWithDiff() {
  const utils = render(<ChangesPanel cwd="/a" onClose={vi.fn()} />);
  fireEvent.click(await screen.findByTitle("keep.txt"));
  await screen.findByTestId("diff-editor");
  return utils;
}

function drag(from: number, to: number) {
  fireEvent.mouseDown(divider(), { clientY: from });
  fireEvent.mouseMove(document, { clientY: to });
  fireEvent.mouseUp(document);
}

function resize(px: number) {
  space = px;
  act(() => { window.dispatchEvent(new Event("resize")); });
}

describe("CV6: the divider between the file list and the diff", () => {
  it("cd_drag_resizes: dragging down makes the list taller and the diff shorter; up does the reverse", async () => {
    await openWithDiff();
    expect(listPx()).toBe(240); // 40% of 600, today's height
    drag(300, 350);
    expect(listPx()).toBe(290);
    expect(divider().getAttribute("aria-valuenow")).toBe(String(Math.round((290 / 600) * 100)));
    drag(300, 200);
    expect(listPx()).toBe(190);
    // The diff takes the rest: it grows, it has no fixed height.
    const body = document.querySelector(".cv-body") as HTMLElement;
    expect(body.style.height).toBe("");
    expect(body.previousElementSibling?.className).toBe("cv-pathbar");
  });

  it("cd_limits: the list stays at least 96 px, the diff at least 160 px, and shrinking keeps the diff's minimum", async () => {
    await openWithDiff();
    expect(LIST_MIN_PX).toBe(96);
    expect(DIFF_MIN_PX).toBe(160);
    drag(300, -1000);
    expect(listPx()).toBe(96);
    drag(300, 5000);
    expect(listPx()).toBe(600 - 160);
    resize(400);
    expect(listPx()).toBe(400 - 160);
    resize(200); // too small for both: the diff's minimum wins
    expect(listPx()).toBe(40);
    resize(600);
    expect(listPx()).toBe(440); // the fraction was kept, not the clamped height
  });

  it("cd_persist: the fraction is saved and restored; double-click resets it to 40%", async () => {
    const first = await openWithDiff();
    drag(300, 360);
    expect(listPx()).toBe(300);
    expect(JSON.parse(localStorage.getItem(CHANGES_SPLIT_KEY)!)).toBeCloseTo(0.5);
    first.unmount();

    await openWithDiff();
    expect(listPx()).toBe(300);
    fireEvent.doubleClick(divider());
    expect(listPx()).toBe(240);
    expect(JSON.parse(localStorage.getItem(CHANGES_SPLIT_KEY)!)).toBeCloseTo(0.4);
  });

  it("cd_persist: a stored value that is not a fraction falls back to 40%", async () => {
    localStorage.setItem(CHANGES_SPLIT_KEY, JSON.stringify("tall"));
    await openWithDiff();
    expect(listPx()).toBe(240);
  });

  it("cd_keyboard: the separator has its role, orientation and value; arrows move 16 px, Home and End jump to the limits", async () => {
    await openWithDiff();
    const d = divider();
    expect(d.getAttribute("aria-orientation")).toBe("horizontal");
    expect(d.getAttribute("aria-valuenow")).toBe("40");
    expect(d.tabIndex).toBe(0);
    fireEvent.keyDown(d, { key: "ArrowDown" });
    expect(listPx()).toBe(256);
    fireEvent.keyDown(d, { key: "ArrowUp" });
    fireEvent.keyDown(d, { key: "ArrowUp" });
    expect(listPx()).toBe(224);
    fireEvent.keyDown(d, { key: "Home" });
    expect(listPx()).toBe(96);
    expect(d.getAttribute("aria-valuenow")).toBe("16");
    fireEvent.keyDown(d, { key: "End" });
    expect(listPx()).toBe(440);
    expect(JSON.parse(localStorage.getItem(CHANGES_SPLIT_KEY)!)).toBeCloseTo(440 / 600);
    fireEvent.keyDown(d, { key: "ArrowDown" });
    expect(listPx()).toBe(440);
  });

  it("cd_drag_cleanup: mouseup, window blur and visibilitychange each end the drag and reset the body", async () => {
    await openWithDiff();
    const enders: (() => void)[] = [
      () => fireEvent.mouseUp(document),
      () => fireEvent.blur(window),
      () => fireEvent(document, new Event("visibilitychange")),
    ];
    for (const end of enders) {
      const before = listPx();
      fireEvent.mouseDown(divider(), { clientY: 300 });
      expect(document.body.style.cursor).toBe("row-resize");
      expect(document.body.style.userSelect).toBe("none");
      fireEvent.mouseMove(document, { clientY: 310 });
      expect(listPx()).toBe(before + 10);
      end();
      expect(document.body.style.cursor).toBe("");
      expect(document.body.style.userSelect).toBe("");
      fireEvent.mouseMove(document, { clientY: 400 });
      expect(listPx()).toBe(before + 10);
    }
  });

  it("cd_no_diff: with no file selected the divider is hidden and the list fills the panel", async () => {
    render(<ChangesPanel cwd="/a" onClose={vi.fn()} />);
    await screen.findByTitle("keep.txt");
    expect(screen.queryByRole("separator")).toBeNull();
    expect(list().style.height).toBe("");
    expect(list().classList.contains("cv-list-full")).toBe(true);
    fireEvent.click(screen.getByTitle("keep.txt"));
    await waitFor(() => expect(screen.getByRole("separator")).toBeTruthy());
    expect(list().classList.contains("cv-list-full")).toBe(false);
  });
});
