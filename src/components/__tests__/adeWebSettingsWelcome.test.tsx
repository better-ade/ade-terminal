import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * Story AW1, the two places a person sees it: the Settings switch that turns
 * ade web at launch on and off, and the Welcome card's line about it.
 */

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => {
    if (command === "check_command_exists") throw new Error("not found");
    return null;
  }),
}));
vi.mock("../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async () => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  detachInstance: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import SettingsPanel from "../SettingsPanel";
import Welcome from "../Welcome";
import { useSettingsStore } from "../../stores/settingsStore";

const SETTINGS_KEY = "better-terminal-settings";
const SWITCH = "Start ade web when Better Terminal opens";

beforeEach(() => {
  localStorage.clear();
  vi.mocked(invoke).mockClear();
  useSettingsStore.setState({ startAdeWeb: true, showSettings: false, settingsTab: "theme" });
});
afterEach(cleanup);

describe("aw1_settings_switch", () => {
  it("aw1_settings_switch: Settings > Terminal has the switch, on by default, and it flips startAdeWeb", async () => {
    render(<SettingsPanel />);
    act(() => {
      useSettingsStore.getState().setShowSettings(true);
      useSettingsStore.getState().setSettingsTab("terminal");
    });
    const box = screen.getByRole("checkbox", { name: SWITCH }) as HTMLInputElement;
    expect(box.checked).toBe(true);

    fireEvent.click(box);
    expect(useSettingsStore.getState().startAdeWeb).toBe(false);
    expect(box.checked).toBe(false);
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!).startAdeWeb).toBe(false);

    fireEvent.click(box);
    expect(useSettingsStore.getState().startAdeWeb).toBe(true);
    expect(box.checked).toBe(true);
  });
});

describe("aw1_welcome_line", () => {
  it("aw1_welcome_line: the start screen shows the ade web line under the tools", async () => {
    render(<Welcome />);
    const card = await screen.findByRole("dialog", { name: "Welcome" });
    const line = screen.getByText("ade web: the agents' dashboard opens in its own tab; open its link and type the code.");
    expect(card.contains(line)).toBe(true);
    // Under the tools: after their list, and not a row of it.
    const tools = card.querySelector("ul")!;
    expect(tools.contains(line)).toBe(false);
    expect(tools.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // It is a note, not a check: ade is not looked up by the card.
    await waitFor(() => expect(screen.getAllByText("missing")).toHaveLength(3));
    const checked = vi.mocked(invoke).mock.calls.filter(([c]) => c === "check_command_exists").map(([, a]) => (a as { command: string }).command);
    expect(checked.sort()).toEqual(["claude", "gh", "git"]);
  });
});
