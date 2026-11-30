import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ opened: [] as string[] }));
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async (u: string) => { h.opened.push(u); }),
}));

import { isArtifactUrl, openLink, setArtifactHost, OPEN_ARTIFACT_EVENT } from "../artifactLinks";
import {
  ARTIFACT_TABS_KEY, MAX_TABS, emptyTabs, tabsReducer, loadTabs, saveTabs, webviewBounds, type Rect,
  blockedOffer, openInBrowser, viewerCall, shortUrl, BAR_URL_MAX,
} from "../artifactViewer";

describe("av_link_routing", () => {
  it("takes claude.ai artifact links only", () => {
    for (const ok of [
      "https://claude.ai/artifact/abc-123_X",
      "https://www.claude.ai/artifact/abc",
      "https://claude.ai/artifact/abc/view?x=1#y",
      "https://CLAUDE.ai/artifact/abc",
    ]) expect(isArtifactUrl(ok), ok).toBe(true);
    for (const no of [
      "https://claude.ai/chat/abc",
      "https://claude.ai/code/artifact/abc",
      "https://claude.ai/",
      "https://claude.ai/artifact/",
      "https://claude.ai/artifact/a%2Fb",
      "https://claude.ai.evil.com/artifact/abc",
      "https://evilclaude.ai/artifact/abc",
      "https://claude.ai./artifact/abc",
      "http://claude.ai/artifact/abc",
      "https://claude.ai:444/artifact/abc",
      "https://x@claude.ai/artifact/abc",
      "javascript:alert(1)//claude.ai/artifact/abc",
      "not a url",
    ]) expect(isArtifactUrl(no), no).toBe(false);
  });

  beforeEach(() => { h.opened.length = 0; setArtifactHost(false); });

  it("opens an artifact link in the panel, everything else in the browser", () => {
    const seen: string[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent<{ url: string }>).detail.url);
    window.addEventListener(OPEN_ARTIFACT_EVENT, on);
    setArtifactHost(true);
    openLink("https://claude.ai/artifact/abc");
    openLink("https://claude.ai/chat/abc");
    openLink("https://claude.ai.evil.com/artifact/abc");
    expect(seen).toEqual(["https://claude.ai/artifact/abc"]);
    expect(h.opened).toEqual(["https://claude.ai/chat/abc", "https://claude.ai.evil.com/artifact/abc"]);
    window.removeEventListener(OPEN_ARTIFACT_EVENT, on);
  });

  it("goes to the browser in a window with no panel (detached)", () => {
    const on = vi.fn();
    window.addEventListener(OPEN_ARTIFACT_EVENT, on);
    openLink("https://claude.ai/artifact/abc");
    expect(on).not.toHaveBeenCalled();
    expect(h.opened).toEqual(["https://claude.ai/artifact/abc"]);
    window.removeEventListener(OPEN_ARTIFACT_EVENT, on);
  });
});

describe("av_tabs", () => {
  const A = "https://claude.ai/artifact/a";
  const B = "https://claude.ai/artifact/b";

  it("two artifacts are two tabs; the same one again is the same tab", () => {
    let s = tabsReducer(emptyTabs, { type: "open", url: A });
    s = tabsReducer(s, { type: "open", url: B });
    expect(s.tabs.map((t) => t.url)).toEqual([A, B]);
    expect(s.tabs.find((t) => t.id === s.active)?.url).toBe(B);
    s = tabsReducer(s, { type: "open", url: A });
    expect(s.tabs).toHaveLength(2);
    expect(s.tabs.find((t) => t.id === s.active)?.url).toBe(A);
  });

  it("closing the active tab activates a neighbour; titles follow the page", () => {
    let s = tabsReducer(emptyTabs, { type: "open", url: A });
    s = tabsReducer(s, { type: "open", url: B });
    s = tabsReducer(s, { type: "title", title: "Bee" });
    expect(s.tabs[1].title).toBe("Bee");
    s = tabsReducer(s, { type: "close", id: s.active! });
    expect(s.tabs.map((t) => t.url)).toEqual([A]);
    expect(s.active).toBe(s.tabs[0].id);
    s = tabsReducer(s, { type: "close", id: s.active! });
    expect(s).toEqual(emptyTabs);
  });

  it("ignores a URL that is not an artifact link, and keeps at most MAX_TABS", () => {
    expect(tabsReducer(emptyTabs, { type: "open", url: "https://evil.com/" })).toBe(emptyTabs);
    let s = emptyTabs;
    for (let i = 0; i < MAX_TABS + 3; i++) s = tabsReducer(s, { type: "open", url: `${A}${i}` });
    expect(s.tabs).toHaveLength(MAX_TABS);
    expect(s.tabs[s.tabs.length - 1].url).toBe(`${A}${MAX_TABS + 2}`);
  });

  it("restores the tabs and the last opened one on restart, URLs only", () => {
    localStorage.clear();
    let s = tabsReducer(emptyTabs, { type: "open", url: A });
    s = tabsReducer(s, { type: "open", url: B });
    s = tabsReducer(s, { type: "title", title: "Secret title" });
    saveTabs(s);
    const raw = localStorage.getItem(ARTIFACT_TABS_KEY)!;
    expect(JSON.parse(raw)).toEqual({ urls: [A, B], active: B });
    expect(raw).not.toContain("Secret");
    const back = loadTabs();
    expect(back.tabs.map((t) => t.url)).toEqual([A, B]);
    expect(back.tabs.find((t) => t.id === back.active)?.url).toBe(B);
  });

  it("drops what is not an artifact link when restoring", () => {
    localStorage.setItem(ARTIFACT_TABS_KEY, JSON.stringify({ urls: ["https://evil.com/", A, 5], active: "https://evil.com/" }));
    const back = loadTabs();
    expect(back.tabs.map((t) => t.url)).toEqual([A]);
    expect(back.tabs.find((t) => t.id === back.active)?.url).toBe(A);
    localStorage.setItem(ARTIFACT_TABS_KEY, "{not json");
    expect(loadTabs()).toEqual(emptyTabs);
  });
});

describe("av_bounds_follow_panel", () => {
  const panel: Rect = { left: 800, top: 0, right: 1200, bottom: 800 };
  const body: Rect = { left: 800, top: 72, right: 1200, bottom: 800 };
  const win = { width: 1200, height: 800 };

  it("follows the panel's body", () => {
    expect(webviewBounds({ body, panel, window: win, visible: true, covered: false }))
      .toEqual({ x: 800, y: 72, width: 400, height: 728 });
    const wider: Rect = { left: 600, top: 72, right: 1200, bottom: 800 };
    expect(webviewBounds({ body: wider, panel: { ...panel, left: 600 }, window: win, visible: true, covered: false }))
      .toEqual({ x: 600, y: 72, width: 600, height: 728 });
  });

  it("never reaches past the panel (the terminal is to its left) or the window", () => {
    const spill: Rect = { left: 700, top: 72, right: 1300, bottom: 900 };
    expect(webviewBounds({ body: spill, panel, window: win, visible: true, covered: false }))
      .toEqual({ x: 800, y: 72, width: 400, height: 728 });
  });

  it("hides when the panel hides, has no room, or something covers it", () => {
    expect(webviewBounds({ body, panel, window: win, visible: false, covered: false })).toBeNull();
    expect(webviewBounds({ body, panel, window: win, visible: true, covered: true })).toBeNull();
    const none: Rect = { left: 800, top: 72, right: 800, bottom: 800 };
    expect(webviewBounds({ body: none, panel, window: win, visible: true, covered: false })).toBeNull();
    const nan: Rect = { left: NaN, top: 72, right: 1200, bottom: 800 };
    expect(webviewBounds({ body: nan, panel, window: win, visible: true, covered: false })).toBeNull();
  });
});

describe("av_blocked_offer (M2, M3)", () => {
  const A = "https://claude.ai/artifact/aaa";
  it("offers a blocked http(s) link by its full URL, never another scheme", () => {
    expect(blockedOffer({ url: "https://evil.com/x?y", reason: "navigation" }, A)).toEqual({ text: "Blocked https://evil.com/x?y", url: "https://evil.com/x?y" });
    expect(blockedOffer({ url: "https://claude.site/a", reason: "top-frame" }, A)).toEqual({ text: "Blocked https://claude.site/a", url: "https://claude.site/a" });
    expect(blockedOffer({ url: "https://evil.com/pop", reason: "new-window" }, A)).toEqual({ text: "Blocked https://evil.com/pop", url: "https://evil.com/pop" });
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "", 3, null]) expect(blockedOffer({ url: bad, reason: "navigation" }, A)).toBeNull();
    expect(blockedOffer(null, A)).toBeNull();
  });
  it("N4: a long URL is cut with an ellipsis; the whole URL is still what opens", () => {
    const long = `https://evil.example/${"a".repeat(300)}`;
    const o = blockedOffer({ url: long, reason: "navigation" }, A)!;
    expect(o.url).toBe(long);
    expect(o.text.startsWith("Blocked https://evil.example/aaa")).toBe(true);
    expect(o.text.endsWith("…")).toBe(true);
    expect(o.text.length).toBe("Blocked ".length + BAR_URL_MAX);
    expect(shortUrl("https://a.example/")).toBe("https://a.example/");
  });
  it("a download offers its link, or the artifact when the link cannot leave the viewer", () => {
    expect(blockedOffer({ url: "https://claude.ai/f.pdf", reason: "download" }, A)).toEqual({ text: "Downloads are off in the viewer: https://claude.ai/f.pdf", url: "https://claude.ai/f.pdf" });
    expect(blockedOffer({ url: "blob:https://claude.ai/1", reason: "download" }, A)).toEqual({ text: `Downloads are off in the viewer: ${A}`, url: A });
    expect(blockedOffer({ url: "data:text/plain,x", reason: "download" }, null)).toBeNull();
  });
  it("openInBrowser opens http(s) only", async () => {
    const opened: string[] = [];
    const open = async (u: string) => { opened.push(u); };
    await openInBrowser(open, "https://a.example/");
    await expect(openInBrowser(open, "javascript:alert(1)")).rejects.toThrow(/http/);
    await expect(openInBrowser(open, "file:///x")).rejects.toThrow(/http/);
    expect(opened).toEqual(["https://a.example/"]);
  });
});

describe("av_close_open_race (L2): viewer calls run in order", () => {
  it("a call starts only after the one before it settles, failed or not", async () => {
    const log: string[] = [];
    let releaseClose = () => {};
    const invoke = vi.fn(async (cmd: string) => {
      log.push(`start ${cmd}`);
      if (cmd === "artifact_close") await new Promise<void>((r) => { releaseClose = r; });
      if (cmd === "artifact_bounds") throw new Error("boom");
      log.push(`end ${cmd}`);
    });
    const close = viewerCall(invoke, "artifact_close");
    const bounds = viewerCall(invoke, "artifact_bounds", { bounds: null });
    const open = viewerCall(invoke, "artifact_open", { url: "x" });
    await Promise.resolve();
    await Promise.resolve();
    expect(log).toEqual(["start artifact_close"]);
    releaseClose();
    await close;
    await expect(bounds).rejects.toThrow("boom");
    await open;
    expect(log).toEqual(["start artifact_close", "end artifact_close", "start artifact_bounds", "start artifact_open", "end artifact_open"]);
  });
});
