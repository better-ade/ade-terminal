import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Story ST1, slice 2 ("No method layer"): ADE Terminal carries no agent
 * profiles, no roles, no orchestrator and no project setup. ade brings the
 * method; the picker offers CLIs (st_no_profiles), opening a folder writes
 * nothing into it (st_untouched_project), and an older release's profile,
 * orchestrator and setup keys load and are ignored (st_old_settings).
 */

// The invoke mock does what the Rust commands do to the disk, so a test can
// see a write in the folder itself rather than trust a list of calls.
const tauri = vi.hoisted(() => ({
  calls: [] as { command: string; args: Record<string, unknown> }[],
  ptyWrites: [] as string[],
}));

vi.mock("@tauri-apps/api/core", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  return {
    invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
      tauri.calls.push({ command, args });
      if (command.startsWith("state_list_")) return [];
      switch (command) {
        case "check_command_exists":
          throw new Error("not installed");
        case "launch_rules":
          return { ask: ["mcp__*orgo*__*create*"], continuousDeny: [], guard: null };
        case "pty_line_editor_ready":
          return true;
        case "write_pty":
          tauri.ptyWrites.push(new TextDecoder().decode(new Uint8Array(args.data as number[])));
          return null;
        case "project_root":
          return String(args.path);
        case "project_setup_status":
          return { isGit: true, missing: ["CLAUDE.md"], needsImport: true, stacks: [] };
        case "project_setup_apply": {
          const root = String(args.root);
          for (const f of (args.files as { path: string; content: string }[]) ?? []) write(path.join(root, f.path), f.content);
          write(path.join(root, "CLAUDE.md"), String(args.import ?? ""));
          return { created: [], appendedImport: true, agents: 0 };
        }
        case "create_directory":
          fs.mkdirSync(String(args.path), { recursive: true });
          return String(args.path);
        case "write_text_file":
          write(String(args.path), String(args.content));
          return null;
        default:
          return null;
      }
    }),
  };
});
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, destroy: async () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("../hooks/useTerminal", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPtyCwd: vi.fn(async () => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  stopIdlePolling: vi.fn(),
}));
vi.mock("../components/PaneContainer", () => ({ default: () => null }));
vi.mock("../components/TerminalPane", () => ({ default: () => null }));
vi.mock("../components/Scratchpad", () => ({ default: () => null }));
vi.mock("../components/Tour", () => ({ default: () => null }));
vi.mock("../lib/terminalOpen", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalOpen: () => () => {},
}));
vi.mock("../stores/agentStatusStore", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  watchAgentStatus: () => () => {},
}));

Element.prototype.scrollIntoView = vi.fn();

const SRC = resolve(__dirname, "..");
const flush = () => new Promise((r) => setTimeout(r, 0));
/** Role titles and curated profile names an older picker offered. */
const PROFILE = /Auth Architect|Code Reviewer|Adversarial Reviewer|Product Manager|Scrum Master|Orchestrator|Declares ownership/;

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  tauri.calls.length = 0;
  tauri.ptyWrites.length = 0;
});

describe("st_no_profiles: the agent picker offers CLIs only", () => {
  it("lists one row per CLI and no profile, role or category", async () => {
    const { default: AgentPicker } = await import("../components/AgentPicker");
    const { PROVIDERS } = await import("../data/providers");
    render(<AgentPicker onClose={vi.fn()} />);
    await act(flush);
    const rows = screen.getAllByTestId("agent-row");
    expect(rows.map((r) => r.querySelector("[data-testid='agent-name']")?.textContent)).toEqual(PROVIDERS.map((p) => p.name));
    expect(document.body.textContent ?? "").not.toMatch(PROFILE);
    expect(screen.queryByRole("button", { name: "Roles" })).toBeNull();
  });

  it("launches the plain CLI and writes no role file", async () => {
    const { default: AgentPicker } = await import("../components/AgentPicker");
    const { useTabStore } = await import("../stores/tabStore");
    const { useSettingsStore } = await import("../stores/settingsStore");
    useSettingsStore.getState().setDefaultProvider("claude");
    act(() => { useTabStore.getState().addTab("Fresh"); });
    useTabStore.getState().setPtyId(useTabStore.getState().getActivePane()!.id, 5);
    render(<AgentPicker onClose={vi.fn()} />);
    await act(flush);
    await act(async () => { fireEvent.click(screen.getAllByText("Claude")[0]); await flush(); });
    await act(async () => { fireEvent.click(screen.getByText(/This terminal/)); await flush(); await flush(); });
    // The line is typed once the shell's line editor answers ready.
    await waitFor(() => expect(tauri.ptyWrites.length).toBe(1));
    expect(tauri.ptyWrites).toEqual([`claude --settings '{"permissions":{"ask":["mcp__*orgo*__*create*"]}}'\r`]);
    const written = tauri.calls.filter((c) => c.command === "write_text_file" || c.command === "create_directory");
    expect(written).toEqual([]);
  });

  it("no palette command, shortcut or tab type reaches an orchestrator", async () => {
    const { default: CommandPalette } = await import("../components/CommandPalette");
    render(<CommandPalette onClose={vi.fn()} onToggleScratchpad={vi.fn()} onOpenAgentPicker={vi.fn()} />);
    await act(flush);
    expect(document.body.textContent ?? "").toMatch(/New Tab/i);
    for (const query of ["orchestrator", "set up", "agents"]) {
      fireEvent.change(screen.getByPlaceholderText("Type a command..."), { target: { value: query } });
      expect(document.body.textContent ?? "").not.toMatch(/Orchestrator|Set up (this )?project/i);
    }
    const { SHORTCUTS } = await import("../lib/shortcuts");
    expect(Object.keys(SHORTCUTS)).not.toContain("orchestrator");
    const { SHORTCUT_GROUPS } = await import("../lib/shortcutList");
    expect(JSON.stringify(SHORTCUT_GROUPS)).not.toMatch(/orchestrator/i);
    expect(readFileSync(resolve(SRC, "stores/tabStore.ts"), "utf8")).not.toMatch(/orchestrator/i);
    expect(readFileSync(resolve(SRC, "App.tsx"), "utf8")).not.toMatch(/orchestrator|useProjectSetup|project-setup/i);
  });

  it("the method code is gone from the app", () => {
    for (const gone of [
      "data/curatedAgents.ts", "data/roles.ts", "data/domains.ts", "data/pickerItems.ts", "data/taskRouter.ts",
      "lib/agentComposition.ts", "lib/agentSpec.ts", "lib/agentLaunch.ts", "lib/pluginContent.ts", "lib/anthropic.ts",
      "lib/projectSetup.ts", "lib/projectMethodology.ts", "hooks/useProjectSetup.ts",
      "components/OrchestratorTab.tsx", "components/AgentsTab.tsx", "stores/orchestratorStore.ts",
    ]) {
      expect(existsSync(resolve(SRC, gone)), gone).toBe(false);
    }
  });
});

/** Every file and folder under `dir`, relative to it, sorted. */
function listing(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const full = join(at, name);
      out.push(full.slice(dir.length + 1));
      if (statSync(full).isDirectory()) walk(full);
    }
  };
  walk(dir);
  return out.sort();
}

describe("st_untouched_project: opening a project folder writes nothing into it", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ade-untouched-"));
    mkdirSync(join(dir, ".git"));
    writeFileSync(join(dir, "README.md"), "a project\n");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("opening it from New tab and running a terminal there leave its file list as it was", async () => {
    const before = listing(dir);
    // What v0.24.0 had on: the setting that set every project up.
    localStorage.setItem("better-terminal-settings", JSON.stringify({ autoProjectSetup: true }));
    vi.resetModules();
    const { openProjectTab } = await import("../lib/newTab");
    const { default: App } = await import("../App");
    const { usePaneCwd } = await import("../stores/paneMetaStore");
    const { useTabStore } = await import("../stores/tabStore");
    render(<App />);
    await act(async () => {
      await openProjectTab(dir);
      const pane = useTabStore.getState().getActivePane();
      if (pane) usePaneCwd.setState((s) => ({ cwds: { ...s.cwds, [pane.id]: dir } }));
      for (let i = 0; i < 5; i++) await flush();
    });
    expect(listing(dir)).toEqual(before);
    expect(tauri.calls.map((c) => c.command)).not.toContain("project_setup_apply");
  });
});

describe("st_old_settings (method part): v0.24.0's profile and orchestrator state loads and is ignored", () => {
  const V0_24_0: Record<string, string> = {
    "better-terminal-settings": JSON.stringify({
      themeId: "precision-dark", fontSize: 15, askOnNewTab: true, defaultProvider: "claude",
      autoProjectSetup: true, anthropicApiKey: "sk-not-a-real-key", orchestratorModel: "claude-sonnet-4-5",
      orchestratorProvider: "anthropic", ollamaModel: "llama3",
    }),
    "better-terminal-orchestrator": JSON.stringify({ sessions: [{ id: "s1", name: "New Project", messages: [] }] }),
    "ade-project-setup-done": JSON.stringify(["/code/shop"]),
    "ade-project-agents-removed": JSON.stringify({ "/code/shop": ["qa"] }),
    "ade-project-setup-declined": JSON.stringify(["/code/old"]),
    "ade-session": JSON.stringify({
      activeTabId: "t2",
      tabs: [
        { id: "t1", name: "shell", type: "terminal", activePaneId: "p1", root: { type: "pane", pane: { id: "p1" } } },
        { id: "t2", name: "Orchestrator", type: "orchestrator", orchestratorSessionId: "s1", activePaneId: "p2", root: { type: "pane", pane: { id: "p2" } } },
      ],
    }),
    "better-terminal-agent-tracker": JSON.stringify({ sessions: [{ paneId: "p1", name: "Auth Architect", icon: "AA", provider: "claude", roleId: "architect", startedAt: 1 }] }),
  };
  const DROPPED = ["anthropicApiKey", "orchestratorModel", "orchestratorProvider", "autoProjectSetup"];

  beforeEach(() => {
    localStorage.clear();
    for (const [k, v] of Object.entries(V0_24_0)) localStorage.setItem(k, v);
    vi.resetModules();
  });

  it("loads the settings and drops the profile and orchestrator keys", async () => {
    const { useSettingsStore } = await import("../stores/settingsStore");
    const s = useSettingsStore.getState() as unknown as Record<string, unknown>;
    expect(s.fontSize).toBe(15);
    expect(s.ollamaModel).toBe("llama3");
    for (const key of DROPPED) expect(s, key).not.toHaveProperty(key);
    // Saving again does not carry them forward.
    useSettingsStore.getState().setFontSize(16);
    const saved = JSON.parse(localStorage.getItem("better-terminal-settings") ?? "{}");
    expect(saved.fontSize).toBe(16);
    for (const key of DROPPED) expect(saved, key).not.toHaveProperty(key);
  });

  it("the orchestrator and project-setup keys are not persisted or synced any more", async () => {
    const { isPersistedKey } = await import("../lib/persistence");
    const sync = readFileSync(resolve(SRC, "../src-tauri/src/sync.rs"), "utf8");
    for (const key of ["better-terminal-orchestrator", "ade-project-setup-done", "ade-project-agents-removed", "ade-project-setup-declined"]) {
      expect(isPersistedKey(key), key).toBe(false);
      expect(sync, key).not.toContain(key);
    }
  });

  it("App renders over that state and the saved orchestrator tab is dropped", async () => {
    const { default: App } = await import("../App");
    const { useTabStore } = await import("../stores/tabStore");
    expect(() => render(<App />)).not.toThrow();
    await act(flush);
    const tabs = useTabStore.getState().tabs as { name: string; type?: string }[];
    expect(tabs.length).toBeGreaterThan(0);
    expect(tabs.map((t) => t.type)).not.toContain("orchestrator");
    expect(tabs.map((t) => t.name)).toContain("shell");
  });
});
