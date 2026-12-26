import { act } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Story: skills in the command palette. A picked skill waits in the scratchpad.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ readImage: vi.fn() }));
vi.mock("../../hooks/useTerminal", () => ({ isPaneActive: () => false, destroyInstance: vi.fn(), paneBusy: async () => null }));

import { invoke } from "@tauri-apps/api/core";
import { createRef } from "react";
import Scratchpad, { type ScratchpadHandle } from "../Scratchpad";
import { setSkillCommand } from "../../lib/scratchpadAppend";
import { useTabStore, ownViewOnly, type Tab } from "../../stores/tabStore";

const frame = () => act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });

beforeEach(() => {
  vi.mocked(invoke).mockClear();
  const a: Tab = { id: "a", name: "Terminal", ...ownViewOnly({ type: "pane", pane: { id: "a1", ptyId: 41 } }, "a1") };
  useTabStore.setState({ tabs: [a], activeTabId: "a", closedTabs: [] });
});
afterEach(() => localStorage.clear());

describe("sk_pick_fills_scratchpad_and_sends_nothing", () => {
  it("opens a collapsed scratchpad with /a, the cursor at the end and focus in the box", async () => {
    const ref = createRef<ScratchpadHandle>();
    render(<Scratchpad ref={ref} />);
    act(() => ref.current!.close());
    expect(screen.queryByRole("textbox")).toBeNull();

    act(() => setSkillCommand("a"));
    await frame();

    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(box.value).toBe("/a ");
    expect(document.activeElement).toBe(box);
    expect([box.selectionStart, box.selectionEnd]).toEqual([3, 3]);
    expect(vi.mocked(invoke).mock.calls.map((c) => c[0])).not.toContain("write_pty");
  });

  it("sk_pick_keeps_the_draft", async () => {
    render(<Scratchpad />);
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "/old fix the bug" } });
    box.setSelectionRange(0, 0);

    act(() => setSkillCommand("a"));
    await frame();

    expect(box.value).toBe("/a fix the bug");
    expect([box.selectionStart, box.selectionEnd]).toEqual([14, 14]);
  });
});
