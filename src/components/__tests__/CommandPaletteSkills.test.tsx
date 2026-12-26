import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

// Story: skills in the command palette.
const disk = vi.hoisted(() => ({ empty: false }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: { path: string }) => {
    if (command === "list_directory" && !disk.empty) {
      if (args.path === "~/.claude/skills") return [{ name: "a", is_dir: true }];
      if (args.path === "/code/shop/.claude/skills") return [{ name: "b", is_dir: false }];
    }
    if (command === "read_text_head") {
      const text = args.path.endsWith("/a/SKILL.md")
        ? "---\ndescription: Writes the <b>release</b> notes\n---\n"
        : "---\ndescription: Deploys the shop\n---\n";
      return { text, size: text.length, truncated: false, binary: false, lossy: false };
    }
    if (command === "project_root") return "/code/shop";
    throw new Error(`unexpected command: ${command}`);
  }),
}));
vi.mock("../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async () => "/code/shop/src"),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
}));

Element.prototype.scrollIntoView = vi.fn();

import { invoke } from "@tauri-apps/api/core";
import CommandPalette from "../CommandPalette";
import { SCRATCHPAD_SKILL_EVENT } from "../../lib/scratchpadAppend";
import { useTabStore, ownViewOnly, type Tab } from "../../stores/tabStore";

const onClose = vi.fn();
async function open() {
  render(<CommandPalette onClose={onClose} onToggleScratchpad={vi.fn()} onOpenAgentPicker={vi.fn()} />);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const search = (value: string) =>
  fireEvent.change(screen.getByPlaceholderText("Type a command..."), { target: { value } });

beforeEach(() => {
  disk.empty = false;
  onClose.mockClear();
  vi.mocked(invoke).mockClear();
  const a: Tab = { id: "a", name: "Terminal", ...ownViewOnly({ type: "pane", pane: { id: "a1", ptyId: 41 } }, "a1") };
  useTabStore.setState({ tabs: [a], activeTabId: "a", closedTabs: [] });
});

describe("skills in the command palette", () => {
  it("sk_lists_personal_and_project", async () => {
    await open();
    expect(screen.getByText("Skill: a")).toBeTruthy();
    expect(screen.getByText("Skill: b")).toBeTruthy();
    expect(screen.getByText("Deploys the shop")).toBeTruthy();
    // Shown as plain text, never as markup.
    expect(screen.getByText("Writes the <b>release</b> notes")).toBeTruthy();
  });

  it.each([
    ["release", "Skill: a", "Skill: b"],
    ["Skill: b", "Skill: b", "Skill: a"],
    ["deploys", "Skill: b", "Skill: a"],
  ])("sk_search_matches_name_and_description: %s", async (query, shown, hidden) => {
    await open();
    search(query);
    expect(screen.getByText(shown)).toBeTruthy();
    expect(screen.queryByText(hidden)).toBeNull();
  });

  it("sk_search_matches_name_and_description: the word skills", async () => {
    await open();
    search("skills");
    expect(screen.getByText("Skill: a")).toBeTruthy();
    expect(screen.getByText("Skill: b")).toBeTruthy();
  });

  it("closes, asks the scratchpad for the folder name only, and writes to no terminal", async () => {
    const asked: unknown[] = [];
    const on = (e: Event) => asked.push((e as CustomEvent).detail);
    window.addEventListener(SCRATCHPAD_SKILL_EVENT, on);
    await open();
    fireEvent.click(screen.getByText("Skill: a"));
    window.removeEventListener(SCRATCHPAD_SKILL_EVENT, on);
    expect(onClose).toHaveBeenCalled();
    expect(asked).toEqual([{ name: "a" }]);
    expect(vi.mocked(invoke).mock.calls.map((c) => c[0])).not.toContain("write_pty");
  });

  it("sk_missing_folders_show_nothing", async () => {
    disk.empty = true;
    await open();
    expect(screen.queryByText(/^Skill: /)).toBeNull();
    expect(screen.getByText("New Tab")).toBeTruthy();
  });

  it("sk_missing_folders_show_nothing: with no pane, personal skills are still listed", async () => {
    useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
    await open();
    expect(screen.getByText("Skill: a")).toBeTruthy();
    expect(screen.queryByText("Skill: b")).toBeNull();
  });
});
