import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class { onmessage: unknown = null; } }));
vi.mock("../../hooks/useTerminal", () => ({
  isPaneActive: () => false,
  focusActiveTerminal: vi.fn(() => false),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
}));

Element.prototype.scrollIntoView = vi.fn();

import TabBar from "../TabBar";
import { useTabStore, ownViewOnly, type Tab } from "../../stores/tabStore";
import { shortcutLabel } from "../../lib/shortcuts";

/**
 * Story TB1: the tab bar opens the scratch pad and the vault. Two buttons
 * next to Changes dispatch the window events App already acts on.
 */

const makeTab = (id: string): Tab => ({ id, name: id, ...ownViewOnly({ type: "pane", pane: { id: `${id}1`, ptyId: 1 } }, `${id}1`) });

/** Counts the window events of one name dispatched while `fn` runs. */
function countEvents(name: string, fn: () => void): number {
  let n = 0;
  const on = () => { n += 1; };
  window.addEventListener(name, on);
  try { fn(); } finally { window.removeEventListener(name, on); }
  return n;
}

beforeEach(() => {
  useTabStore.setState({ tabs: [makeTab("a")], activeTabId: "a", closedTabs: [] });
});
afterEach(cleanup);

describe("scratch_pad_button_dispatches", () => {
  it("scratch_pad_button_dispatches: clicking Scratch pad dispatches one toggle-scratchpad event", () => {
    render(<TabBar />);
    const n = countEvents("toggle-scratchpad", () => fireEvent.click(screen.getByRole("button", { name: "Scratch pad" })));
    expect(n).toBe(1);
  });
});

describe("vault_button_dispatches", () => {
  it("vault_button_dispatches: clicking Secrets vault dispatches one open-secrets event", () => {
    render(<TabBar />);
    const n = countEvents("open-secrets", () => fireEvent.click(screen.getByRole("button", { name: "Secrets vault" })));
    expect(n).toBe(1);
  });
});

describe("titles_name_the_shortcut", () => {
  it("titles_name_the_shortcut: each title names its shortcut", () => {
    render(<TabBar />);
    const pad = screen.getByRole("button", { name: "Scratch pad" }).getAttribute("title");
    const vault = screen.getByRole("button", { name: "Secrets vault" }).getAttribute("title");
    expect(pad).toBe(`Scratch pad (${shortcutLabel("scratchpad")})`);
    expect(vault).toBe(`Secrets vault (${shortcutLabel("integrations")}, then Secrets)`);
    expect(pad).toContain(shortcutLabel("scratchpad"));
    expect(vault).toContain(shortcutLabel("integrations"));
  });
});

describe("order_in_the_bar", () => {
  it("order_in_the_bar: Changes, Scratch pad, Secrets vault, Keyboard shortcuts, then Settings", () => {
    render(<TabBar />);
    // Settings has no aria-label; its accessible name is its title.
    const settings = screen.getByTitle(`Settings (${shortcutLabel("settings")})`);
    const right = ["Changes", "Scratch pad", "Secrets vault", "Keyboard shortcuts"]
      .map((name) => screen.getByRole("button", { name }))
      .concat(settings as HTMLButtonElement);
    const all = screen.getAllByRole("button");
    const positions = right.map((b) => all.indexOf(b));
    expect(positions.every((p) => p >= 0)).toBe(true);
    // Adjacent and in this order: nothing else sits between them.
    expect(positions).toEqual(positions.map((_, i) => positions[0] + i));
  });
});
