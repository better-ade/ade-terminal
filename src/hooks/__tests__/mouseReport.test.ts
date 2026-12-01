import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * BUG nan-mouse-report-in-input: "aN;NaNm" appeared in Claude Code's input.
 * xterm 6.0.0 measures a mouse report from the element's computed padding
 * (`parseInt(getPropertyValue("padding-left"))`, browser/input/Mouse.ts);
 * when that is "" the coordinates are NaN, NaN passes the range checks, and
 * the SGR encoder emits `ESC[<0;NaN;NaNm` through onData. A malformed report
 * is never valid input, so wireInput drops it; everything else is unchanged.
 * The real wireInput runs here, with xterm and the backend faked.
 */

const h = vi.hoisted(() => {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args]);
    return Promise.resolve(null as unknown);
  });

  class FakeTerminal {
    data: ((d: string) => void) | null = null;
    key: ((e: KeyboardEvent) => boolean) | null = null;
    onData(fn: (d: string) => void) { this.data = fn; return { dispose() {} }; }
    onResize() { return { dispose() {} }; }
    attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean) { this.key = fn; }
  }

  class Addon {
    activate() {}
    dispose() {}
  }

  return { calls, invoke, FakeTerminal, Addon };
});

vi.mock("@xterm/xterm", () => ({ Terminal: h.FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: h.Addon }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: h.Addon }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: h.Addon }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: h.Addon }));
vi.mock("@xterm/addon-image", () => ({ ImageAddon: h.Addon }));
vi.mock("@xterm/addon-serialize", () => ({ SerializeAddon: h.Addon }));
vi.mock("../../lib/terminalFileLinks", () => ({ registerFileLinks: () => {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke, Channel: class { onmessage: unknown = null; } }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.0.0" }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {} }));

import { isMalformedMouseReport, wireInput } from "../useTerminal";

/** The text each write_pty carried, in order. */
const written = () =>
  h.calls.filter(([c]) => c === "write_pty").map(([, a]) => new TextDecoder().decode(new Uint8Array(a!.data as number[])));

function wired(inputHeld?: () => boolean) {
  const term = new h.FakeTerminal();
  wireInput({ term, ptyId: 7, inputHeld } as unknown as Parameters<typeof wireInput>[0]);
  return term;
}

afterEach(() => {
  h.calls.length = 0;
});

describe("isMalformedMouseReport", () => {
  it("is true for an SGR report with NaN coordinates", () => {
    expect(isMalformedMouseReport("\x1b[<0;NaN;NaNm")).toBe(true);
    expect(isMalformedMouseReport("\x1b[<0;NaN;NaNM")).toBe(true);
    expect(isMalformedMouseReport("\x1b[<32;10;NaNM")).toBe(true);
  });

  it("is false for well-formed reports, keys and pastes", () => {
    expect(isMalformedMouseReport("\x1b[<0;10;5m")).toBe(false);
    expect(isMalformedMouseReport("\x1b[<0;10;5M")).toBe(false);
    expect(isMalformedMouseReport("a")).toBe(false);
    expect(isMalformedMouseReport("NaN")).toBe(false);
    expect(isMalformedMouseReport("\x1b[200~x NaN y\x1b[201~")).toBe(false);
  });
});

describe("wireInput and mouse reports", () => {
  it("nan_report_dropped: an SGR report with NaN coordinates writes nothing to the PTY", () => {
    const term = wired();
    term.data!("\x1b[<0;NaN;NaNm");
    term.data!("\x1b[<0;NaN;NaNM");
    expect(written()).toEqual([]);
  });

  it("valid_reports_pass: real reports, keys and a bracketed paste reach the PTY unchanged", () => {
    const term = wired();
    const inputs = ["\x1b[<0;10;5m", "\x1b[<0;10;5M", "a", "\r", "\x1b[A", "\x1b[200~echo NaN\x1b[201~", "NaN"];
    for (const d of inputs) term.data!(d);
    expect(written()).toEqual(inputs);
  });

  it("held_input_unchanged: while held, text and pastes drop and xterm's replies pass, as before", () => {
    const term = wired(() => true);
    term.data!("ut");
    term.data!("\x1b[200~rm -rf build\r\x1b[201~");
    term.data!("\x1b[?1;2c");
    term.data!("\x1b[3;1R");
    term.data!("\x1b[I");
    term.data!("\x1b[<0;10;5m");
    term.data!("\x1b[<0;NaN;NaNm");
    expect(written()).toEqual(["\x1b[?1;2c", "\x1b[3;1R", "\x1b[I", "\x1b[<0;10;5m"]);
  });
});
