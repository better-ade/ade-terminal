import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import NewTabDialog from "../NewTabDialog";
import { recentProjects, rememberProject } from "../../lib/newTab";
import { CONNECT_EVENT } from "../../lib/connect";
import { useTabStore } from "../../stores/tabStore";

// Opening a project is IPC only: every call is recorded, and git init is the one that may write.
const tauri = vi.hoisted(() => ({
  calls: [] as string[],
  gitInit: [] as string[],
  gitInitError: null as string | null,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    tauri.calls.push(command);
    switch (command) {
      case "project_git_init":
        if (tauri.gitInitError) throw new Error(tauri.gitInitError);
        tauri.gitInit.push(String(args.root));
        return true;
      default:
        throw new Error(`unexpected command: ${command}`);
    }
  }),
}));

// The folder picker is native: the test answers it with the path under test.
const picker = vi.hoisted(() => ({ picked: null as string | null }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => picker.picked) }));

vi.mock("../../hooks/useTerminal", () => ({ getPtyCwd: vi.fn(async () => null), destroyInstance: vi.fn(), detachInstance: vi.fn() }));

const NEWAPP = "/Users/testuser/code/newapp";

const open = (label: RegExp) => fireEvent.click(screen.getByRole("option", { name: label }));
const tabs = () => useTabStore.getState().tabs.length;
const renderDialog = (onClose = vi.fn()) => {
  render(<NewTabDialog onClose={onClose} />);
  return onClose;
};

beforeEach(() => {
  localStorage.clear();
  tauri.calls.length = 0;
  tauri.gitInit.length = 0;
  tauri.gitInitError = null;
});

describe("opening a project", () => {
  it("runs git init for a new project and opens it, with no setup and no BMAD question", async () => {
    picker.picked = NEWAPP;
    const onClose = renderDialog();
    const before = tabs();

    open(/New project/);
    await waitFor(() => expect(tabs()).toBe(before + 1));
    expect(tauri.gitInit).toEqual([NEWAPP]);
    expect(tauri.calls).toEqual(["project_git_init"]);
    expect(onClose).toHaveBeenCalledOnce();
    expect(recentProjects()).toEqual([NEWAPP]);
    expect(document.querySelector(".new-tab-ask")).toBeNull();
  });

  it("opens an existing project with no git init and no other call", async () => {
    picker.picked = NEWAPP;
    renderDialog();
    const before = tabs();

    open(/Open project/);
    await waitFor(() => expect(tabs()).toBe(before + 1));
    expect(tauri.calls).toEqual([]);
    expect(recentProjects()).toEqual([NEWAPP]);
  });
});

describe("when something fails", () => {
  it("shows a git init error in the dialog and keeps it open", async () => {
    tauri.gitInitError = "git is not installed";
    picker.picked = NEWAPP;
    const onClose = renderDialog();
    const before = tabs();

    open(/New project/);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("git is not installed"));
    expect(onClose).not.toHaveBeenCalled();
    expect(tabs()).toBe(before);
  });
});

describe("d1_open_copy", () => {
  it("the Open project row says nothing is written into the folder", () => {
    renderDialog();
    const row = screen.getByRole("option", { name: /Open project/ });
    expect(row.textContent).toContain("nothing is written into it");
    expect(row.textContent).not.toContain("adds what's missing");
  });
});

describe("dt1_connect_reachable", () => {
  const dialog = () => screen.getByRole("dialog", { name: "New tab" });
  const lastCwd = () => {
    const all = useTabStore.getState().tabs;
    const tab = all[all.length - 1];
    return (tab.views[tab.shownView].root as { pane: { initialCwd?: string } }).pane.initialCwd;
  };
  const listening = () => {
    const heard = vi.fn();
    window.addEventListener(CONNECT_EVENT, heard);
    return heard;
  };

  it("dt1_connect_reachable: New tab shows Connect… with key D, and D asks for Connect", () => {
    const heard = listening();
    const onClose = renderDialog();
    const row = screen.getByRole("option", { name: /Connect…/ });
    expect(row.textContent).toContain("~/.ssh/config");
    expect(row.querySelector("kbd")?.textContent).toBe("D");
    fireEvent.keyDown(dialog(), { key: "d" });
    expect(heard).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
    window.removeEventListener(CONNECT_EVENT, heard);
  });

  it("dt1_connect_reachable: clicking the row asks for Connect too", () => {
    const heard = listening();
    renderDialog();
    open(/Connect…/);
    expect(heard).toHaveBeenCalledOnce();
    window.removeEventListener(CONNECT_EVENT, heard);
  });

  it("dt1_connect_reachable: recent projects still open with 1 to 9", async () => {
    rememberProject("/code/b");
    rememberProject("/code/a");
    renderDialog();
    const before = tabs();
    fireEvent.keyDown(dialog(), { key: "2" });
    await waitFor(() => expect(tabs()).toBe(before + 1));
    expect(lastCwd()).toBe("/code/b");
  });

  it("dt1_connect_reachable: Enter on a recent project's row opens that project", async () => {
    rememberProject("/code/b");
    rememberProject("/code/a");
    renderDialog();
    const before = tabs();
    // Five fixed rows (Terminal, New, Open, Source view, Connect), then the projects.
    for (let i = 0; i < 5; i++) fireEvent.keyDown(dialog(), { key: "ArrowDown" });
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("/code/a");
    fireEvent.keyDown(dialog(), { key: "Enter" });
    await waitFor(() => expect(tabs()).toBe(before + 1));
    expect(lastCwd()).toBe("/code/a");
  });
});
