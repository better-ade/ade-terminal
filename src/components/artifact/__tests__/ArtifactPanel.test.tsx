import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, fireEvent, cleanup } from "@testing-library/react";

const h = vi.hoisted(() => ({
  calls: [] as { cmd: string; args: Record<string, unknown> }[],
  listeners: {} as Record<string, (e: { payload: unknown }) => void>,
  opened: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => { h.calls.push({ cmd, args }); return null; }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    h.listeners[name] = cb;
    return () => { delete h.listeners[name]; };
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async (u: string) => { h.opened.push(u); }) }));

import ArtifactPanel from "../ArtifactPanel";
import { ARTIFACT_TABS_KEY } from "../../../lib/artifactViewer";

const A = "https://claude.ai/artifact/aaa";
const B = "https://claude.ai/artifact/bbb";

/** The layout jsdom lacks: the panel on the right of a 1200×800 window. */
let cover: Element | null = null;
const rects: Record<string, DOMRect> = {
  "av-panel": new DOMRect(800, 0, 400, 800),
  "av-body": new DOMRect(800, 80, 400, 720),
};
const origRect = Element.prototype.getBoundingClientRect;

beforeEach(() => {
  vi.useFakeTimers();
  h.calls.length = 0;
  h.opened.length = 0;
  localStorage.clear();
  cover = null;
  Object.defineProperty(window, "innerWidth", { value: 1200, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  Element.prototype.getBoundingClientRect = function () {
    for (const [cls, r] of Object.entries(rects)) if (this.classList.contains(cls)) return r;
    return new DOMRect(0, 0, 0, 0);
  };
  document.elementFromPoint = () => cover ?? document.querySelector(".av-body");
});

afterEach(() => {
  cleanup();
  Element.prototype.getBoundingClientRect = origRect;
  vi.useRealTimers();
});

const tick = async () => { await act(async () => { vi.advanceTimersByTime(400); }); };
const last = (cmd: string) => [...h.calls].reverse().find((c) => c.cmd === cmd);

describe("ArtifactPanel", () => {
  it("av_bounds_follow_panel: opens the link over the panel's body, follows a resize, hides when covered", async () => {
    render(<ArtifactPanel request={{ url: A, seq: 1 }} onClose={() => {}} />);
    await tick();
    expect(last("artifact_open")?.args).toEqual({ url: A, bounds: { x: 800, y: 80, width: 400, height: 720 } });

    rects["av-panel"] = new DOMRect(600, 0, 600, 800);
    rects["av-body"] = new DOMRect(600, 80, 600, 720);
    await tick();
    expect(last("artifact_bounds")?.args).toEqual({ bounds: { x: 600, y: 80, width: 600, height: 720 } });

    // A dialog over the body: the native view would sit on top of it.
    const dialog = document.createElement("div");
    document.body.appendChild(dialog);
    cover = dialog;
    await tick();
    expect(last("artifact_bounds")?.args).toEqual({ bounds: null });
    cover = null;
    dialog.remove();
    await tick();
    expect(last("artifact_bounds")?.args).toEqual({ bounds: { x: 600, y: 80, width: 600, height: 720 } });
    rects["av-panel"] = new DOMRect(800, 0, 400, 800);
    rects["av-body"] = new DOMRect(800, 80, 400, 720);
  });

  it("hides while its own menu is open and while its edge is dragged", async () => {
    render(<ArtifactPanel request={{ url: A, seq: 1 }} onClose={() => {}} />);
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    await tick();
    expect(last("artifact_bounds")?.args).toEqual({ bounds: null });
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await tick();
    expect(last("artifact_bounds")?.args).toEqual({ bounds: { x: 800, y: 80, width: 400, height: 720 } });

    fireEvent.mouseDown(document.querySelector(".av-resize")!);
    await tick();
    expect(last("artifact_bounds")?.args).toEqual({ bounds: null });
    fireEvent.mouseUp(document);
    await tick();
    expect(last("artifact_bounds")?.args?.bounds).not.toBeNull();
  });

  it("av_tabs: two artifacts are two tabs; switching navigates; saved for a restart", async () => {
    const { rerender } = render(<ArtifactPanel request={{ url: A, seq: 1 }} onClose={() => {}} />);
    await tick();
    rerender(<ArtifactPanel request={{ url: B, seq: 2 }} onClose={() => {}} />);
    await tick();
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(last("artifact_open")?.args.url).toBe(B);
    fireEvent.click(tabs[0]);
    await tick();
    expect(last("artifact_open")?.args.url).toBe(A);
    expect(JSON.parse(localStorage.getItem(ARTIFACT_TABS_KEY)!)).toEqual({ urls: [A, B], active: A });
    act(() => h.listeners["artifact-title"]?.({ payload: "My chart" }));
    expect(screen.getByRole("tab", { selected: true }).textContent).toContain("My chart");
  });

  it("reload, open in browser, sign out; closing destroys the web view", async () => {
    const onClose = vi.fn();
    const { unmount } = render(<ArtifactPanel request={{ url: A, seq: 1 }} onClose={onClose} />);
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(last("artifact_reload")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open in browser" }));
    expect(h.opened).toEqual([A]);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(last("artifact_sign_out")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close Artifact panel" }));
    expect(onClose).toHaveBeenCalled();
    unmount();
    expect(last("artifact_close")).toBeTruthy();
  });

  it("the address field opens artifact links only", async () => {
    render(<ArtifactPanel request={{ url: A, seq: 1 }} onClose={() => {}} />);
    await tick();
    const field = screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement;
    act(() => h.listeners["artifact-url"]?.({ payload: "https://claude.ai/login" }));
    expect(field.value).toBe("https://claude.ai/login");
    fireEvent.change(field, { target: { value: "https://evil.com/" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await tick();
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toMatch(/artifact link/i);
    fireEvent.change(field, { target: { value: B } });
    fireEvent.keyDown(field, { key: "Enter" });
    await tick();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
  });
});
