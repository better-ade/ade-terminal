import { describe, expect, it, vi } from "vitest";

/**
 * Story LW1: the image addon (sixel, iTerm images) is not in the startup JS.
 * It loads after the terminal opens, and never onto a terminal already
 * disposed by the time its chunk arrives.
 */

const h = vi.hoisted(() => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const invoke = vi.fn((cmd: string) => (cmd === "create_pty" ? Promise.resolve(7) : Promise.resolve(null as unknown)));

  const terms: FakeTerminal[] = [];
  class FakeTerminal {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    element: HTMLElement | undefined = undefined;
    buffer = { active: { length: 0, getLine: () => undefined } };
    addons: unknown[] = [];
    disposed = false;
    constructor(options: Record<string, unknown>) { this.options = { scrollSensitivity: 1, ...options }; terms.push(this); }
    open(parent: HTMLElement) { this.element = document.createElement("div"); parent.appendChild(this.element); }
    resize() {}
    loadAddon(addon: { activate: (t: FakeTerminal) => void }) {
      this.addons.push(addon);
      addon.activate(this);
    }
    write() {}
    writeln() {}
    focus() {}
    refresh() {}
    dispose() { this.disposed = true; }
    onData() { return { dispose() {} }; }
    onResize() { return { dispose() {} }; }
    attachCustomKeyEventHandler() {}
  }

  class Addon {
    term: FakeTerminal | null = null;
    activate(term: FakeTerminal) { this.term = term; }
    dispose() {}
    onContextLoss() { return { dispose() {} }; }
    proposeDimensions() { return { cols: 80, rows: 24 }; }
    fit() {}
  }
  class ImageAddon extends Addon {
    constructor(readonly opts: unknown) { super(); }
  }

  return { gate, release: () => release(), invoke, terms, FakeTerminal, ImageAddon, Addon };
});

vi.mock("@xterm/xterm", () => ({ Terminal: h.FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: h.Addon }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: h.Addon }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: h.Addon }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: h.Addon }));
vi.mock("@xterm/addon-serialize", () => ({ SerializeAddon: h.Addon }));
// The image chunk arrives only when the test lets it.
vi.mock("@xterm/addon-image", async () => {
  await h.gate;
  return { ImageAddon: h.ImageAddon };
});
vi.mock("../../lib/terminalFileLinks", () => ({ registerFileLinks: () => {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke, Channel: class { onmessage: unknown = null; } }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.0.0" }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {} }));

import { createSubTerminalInstance, destroyInstance, stopIdlePolling } from "../useTerminal";
import { useSettingsStore } from "../../stores/settingsStore";

const flush = () => new Promise((r) => setTimeout(r, 0));
const images = (t: InstanceType<typeof h.FakeTerminal>) => t.addons.filter((a) => a instanceof h.ImageAddon) as InstanceType<typeof h.ImageAddon>[];
const open = (paneId: string) =>
  createSubTerminalInstance(paneId, () => {}, { cwd: null, size: { cols: 80, rows: 24 }, requestId: 1 });

describe("lw_lazy_image: the image addon loads after the terminal opens", () => {
  it("waits for its chunk, skips a terminal disposed meanwhile, and loads into one still open", async () => {
    useSettingsStore.setState({ gpuRendering: false, showBanner: false });
    const gone = open("gone");
    const kept = open("kept");
    await flush();
    const [goneTerm, keptTerm] = h.terms;
    // Open and usable before the image chunk arrives.
    expect(keptTerm.element).toBeDefined();
    expect(images(keptTerm)).toHaveLength(0);

    await gone;
    destroyInstance("gone");
    h.release();
    await kept;
    await flush();
    await flush();

    expect(images(goneTerm)).toHaveLength(0);
    expect(images(keptTerm)).toHaveLength(1);
    expect(images(keptTerm)[0].opts).toEqual({ sixelSupport: true, iipSupport: true });
    destroyInstance("kept");
    stopIdlePolling();
  });
});
