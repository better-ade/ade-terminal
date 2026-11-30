import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, act, fireEvent, cleanup, within } from "@testing-library/react";

const h = vi.hoisted(() => ({
  calls: [] as { cmd: string; args: Record<string, unknown> }[],
  listeners: {} as Record<string, (e: { payload: unknown }) => void>,
  opened: [] as string[],
  /** A command whose calls wait until `release` runs. */
  hold: null as string | null,
  release: [] as (() => void)[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
    h.calls.push({ cmd, args });
    if (cmd === h.hold) await new Promise<void>((r) => h.release.push(r));
    return null;
  }),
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
  h.hold = null;
  h.release.length = 0;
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

const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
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
    await flush();
    expect(last("artifact_reload")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open in browser" }));
    expect(h.opened).toEqual([A]);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    await flush();
    expect(last("artifact_sign_out")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/Signed out/);
    fireEvent.click(screen.getByRole("button", { name: "Close Artifact panel" }));
    expect(onClose).toHaveBeenCalled();
    unmount();
    await flush();
    expect(last("artifact_close")).toBeTruthy();
  });

  it("av_blocked_offer (M2): a blocked link shows a bar; nothing opens until it is clicked", async () => {
    render(<ArtifactPanel request={{ url: A, seq: 1 }} onClose={() => {}} />);
    await tick();
    act(() => h.listeners["artifact-blocked"]?.({ payload: { url: "https://evil.com/x", reason: "navigation" } }));
    await tick();
    const bar = screen.getByRole("group", { name: "Blocked in the viewer" });
    expect(bar.textContent).toContain("Blocked https://evil.com/x");
    expect(h.opened).toEqual([]);
    fireEvent.click(within(bar).getByRole("button", { name: "Open in browser" }));
    await flush();
    expect(h.opened).toEqual(["https://evil.com/x"]);
    expect(screen.queryByRole("group", { name: "Blocked in the viewer" })).toBeNull();
  });

  it("av_blocked_offer: dismissing opens nothing; a non-http link is never offered", async () => {
    render(<ArtifactPanel request={{ url: A, seq: 1 }} onClose={() => {}} />);
    await tick();
    act(() => h.listeners["artifact-blocked"]?.({ payload: { url: "javascript:alert(1)", reason: "navigation" } }));
    expect(screen.queryByRole("group", { name: "Blocked in the viewer" })).toBeNull();
    act(() => h.listeners["artifact-blocked"]?.({ payload: { url: "https://www.claudeusercontent.com/x", reason: "top-frame" } }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await flush();
    expect(screen.queryByRole("group", { name: "Blocked in the viewer" })).toBeNull();
    expect(h.opened).toEqual([]);
  });

  it("N1: a new window from the viewer is offered, and only the bar's click opens it", async () => {
    render(<ArtifactPanel request={{ url: A, seq: 1 }} onClose={() => {}} />);
    await tick();
    expect(h.listeners["artifact-handed-off"]).toBeUndefined();
    act(() => h.listeners["artifact-blocked"]?.({ payload: { url: "https://evil.com/pop", reason: "new-window" } }));
    await tick();
    expect(h.opened).toEqual([]);
    const bar = screen.getByRole("group", { name: "Blocked in the viewer" });
    expect(bar.textContent).toContain("https://evil.com/pop");
    fireEvent.click(within(bar).getByRole("button", { name: "Open in browser" }));
    await flush();
    expect(h.opened).toEqual(["https://evil.com/pop"]);
  });

  it("N4: a URL swapped in just before the click is ignored; the one shown when the pointer went down opens", async () => {
    const X = "https://x.example/shown";
    const Y = "https://y.example/swapped";
    const Z = "https://z.example/later";
    render(<ArtifactPanel request={{ url: A, seq: 1 }} onClose={() => {}} />);
    await tick();
    const send = (url: string) => act(() => h.listeners["artifact-blocked"]?.({ payload: { url, reason: "navigation" } }));
    const open = () => within(screen.getByRole("group", { name: "Blocked in the viewer" })).getByRole("button", { name: "Open in browser" });

    // Swapped 100 ms before the pointer went down: the earlier URL opens.
    send(X);
    await act(async () => { vi.advanceTimersByTime(1000); });
    send(Y);
    await act(async () => { vi.advanceTimersByTime(100); });
    fireEvent.pointerDown(open());
    fireEvent.click(open());
    await flush();
    expect(h.opened).toEqual([X]);

    // Swapped between the pointer going down and the click: the shown one opens.
    send(Y);
    await act(async () => { vi.advanceTimersByTime(1000); });
    fireEvent.pointerDown(open());
    send(Z);
    await act(async () => { vi.advanceTimersByTime(50); });
    fireEvent.click(open());
    await flush();
    expect(h.opened).toEqual([X, Y]);

    // Shown long enough: it is what opens, keyboard or pointer.
    send(Z);
    await act(async () => { vi.advanceTimersByTime(1000); });
    fireEvent.click(open());
    await flush();
    expect(h.opened).toEqual([X, Y, Z]);
  });

  it("N1 (mutation guard): the panel opens a URL only from a click", () => {
    const src = readFileSync(resolve(__dirname, "../ArtifactPanel.tsx"), "utf8");
    // The opener is reached only through `browse`, and `browse` only from onClick.
    expect(src.match(/openUrl/g)?.length).toBe(2); // the import and `browse`
    expect(src).toMatch(/const browse = \(url: string\) => openInBrowser\(openUrl, url\);/);
    const lines = src.split("\n").filter((l) => /\bbrowse\(/.test(l) && !l.includes("const browse"));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l, l).toMatch(/^\s*(onClick=|<button .*onClick=)/);
    expect(src).not.toMatch(/artifact-handed-off/);
  });

  it("av_download_offer (M3): a refused download offers the browser; a blob link offers the artifact", async () => {
    render(<ArtifactPanel request={{ url: A, seq: 1 }} onClose={() => {}} />);
    await tick();
    act(() => h.listeners["artifact-blocked"]?.({ payload: { url: "blob:https://claude.ai/123", reason: "download" } }));
    const bar = screen.getByRole("group", { name: "Blocked in the viewer" });
    expect(bar.textContent).toContain("Downloads are off in the viewer");
    expect(h.opened).toEqual([]);
    fireEvent.click(within(bar).getByRole("button", { name: "Open in browser" }));
    await flush();
    expect(h.opened).toEqual([A]);
  });

  it("av_close_open_race (L2): a quick close and reopen never leaves the new panel empty", async () => {
    const first = render(<ArtifactPanel request={{ url: A, seq: 1 }} onClose={() => {}} />);
    await tick();
    h.hold = "artifact_close";
    first.unmount();
    render(<ArtifactPanel request={{ url: A, seq: 2 }} onClose={() => {}} />);
    await tick();
    // The close is still running: the new panel's open waits behind it.
    const closeAt = h.calls.map((c) => c.cmd).lastIndexOf("artifact_close");
    expect(closeAt).toBeGreaterThan(0);
    expect(h.calls.slice(closeAt + 1).some((c) => c.cmd === "artifact_open")).toBe(false);
    h.hold = null;
    act(() => { for (const r of h.release.splice(0)) r(); });
    await flush();
    await tick();
    const cmds = h.calls.map((c) => c.cmd);
    expect(cmds.lastIndexOf("artifact_open")).toBeGreaterThan(cmds.lastIndexOf("artifact_close"));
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
