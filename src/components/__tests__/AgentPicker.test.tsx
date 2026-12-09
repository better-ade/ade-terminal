import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act, waitFor, cleanup } from "@testing-library/react";
import AgentPicker from "../AgentPicker";
import { useTabStore, allTabPanes } from "../../stores/tabStore";
import { useAgentTrackerStore } from "../../stores/agentTrackerStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { PROVIDERS } from "../../data/providers";
import { decideBusy, type Fg } from "../../lib/paneBusy";
import { clearConnectionPty, markConnectionPty } from "../../lib/terminalCommands";

// AgentPicker's mount effect calls invoke("check_command_exists", ...) for
// each provider to detect installed CLIs. Outside a real Tauri runtime there
// is no IPC bridge, so the unmocked call rejects — but only after the test
// body's synchronous assertions have already run, which trips React's
// "not wrapped in act(...)" warning. Mock invoke so every command resolves
// predictably, and flush it below before asserting.
//
// The mock is also what makes the launch assertions possible: it records the
// bytes handed to write_pty, which is the exact string the shell would run.
const tauri = vi.hoisted(() => ({
  ptyWrites: [] as { id: number; text: string }[],
  fileWrites: [] as { path: string; content: string }[],
  /** What pty_line_editor_ready answers next; null (can't know) once empty. */
  ready: [] as (boolean | null)[],
  neverReady: false,
  /** write_pty rejects, as it does once the terminal's writer has ended. */
  failWrite: false,
  /** Whether a pane still holds this PTY; Rust answers null for a PTY that is gone. */
  ptyOpen: (_id: number): boolean => true,
  events: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    switch (command) {
      case "check_command_exists":
        throw new Error("not installed");
      case "launch_rules":
        return { ask: ["mcp__*orgo*__*create*"], continuousDeny: [], guard: null };
      case "pty_line_editor_ready": {
        const answer = !tauri.ptyOpen(Number(args.id)) ? null : tauri.neverReady ? false : tauri.ready.length ? tauri.ready.shift()! : null;
        tauri.events.push(`ready:${args.id}:${answer}`);
        return answer;
      }
      case "create_directory":
        // Mirrors the Rust command, which expands ~ and returns the real path.
        return String(args.path).replace("~", "/Users/testuser");
      case "write_text_file":
        tauri.fileWrites.push({ path: String(args.path), content: String(args.content) });
        return null;
      case "write_pty":
        if (tauri.failWrite) throw new Error("the terminal is closed");
        tauri.events.push(`write:${args.id}`);
        tauri.ptyWrites.push({
          id: Number(args.id),
          text: new TextDecoder().decode(new Uint8Array(args.data as number[])),
        });
        return null;
      default:
        throw new Error(`unexpected command: ${command}`);
    }
  }),
}));

/** Orgo's ask rules, which every Claude Code launch carries (see launchRules.ts). */
const SETTINGS = `--settings '{"permissions":{"ask":["mcp__*orgo*__*create*"]}}'`;
// What paneBusy says about the active pane. Free by default; the busy-pane
// tests below make it a Hermes or an Ollama pane through the real decision.
const busy = vi.hoisted(() => ({
  paneBusy: vi.fn<(paneId: string) => Promise<string | null>>(async () => null),
}));
vi.mock("../../hooks/useTerminal", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useTerminal")>()),
  paneBusy: busy.paneBusy,
}));

// jsdom has no layout engine, so it doesn't implement scrollIntoView.
// AgentPicker calls it (via a ref effect) to keep the selected row visible.
Element.prototype.scrollIntoView = vi.fn();

const flush = () => new Promise((r) => setTimeout(r, 0));

/** Render AgentPicker and let its provider-detection effect settle inside act(). */
async function renderPicker(onClose: () => void = () => {}) {
  const utils = render(<AgentPicker onClose={onClose} />);
  await act(async () => {
    await flush();
  });
  return utils;
}

/** Give the focused pane a PTY, so launchSpec has somewhere to write. */
function attachPty(ptyId: number) {
  const pane = useTabStore.getState().getActivePane();
  if (!pane) throw new Error("no active pane");
  useTabStore.getState().setPtyId(pane.id, ptyId);
}

/** Click a row by its visible name and let the async launch settle. */
/**
 * Pick an agent and run it in the current terminal.
 *
 * Picking a row no longer launches on its own: it asks where to run, and the
 * launch happens on that answer. These tests assert on what reaches the PTY,
 * so they take the "This terminal" branch — the equivalent of the old
 * single-click behaviour.
 */
async function clickRow(name: string) {
  // A failed launch leaves the prompt open so the attempt can be retried with
  // a different provider — and its "Run <name> in" line repeats the name, so
  // the row is only clicked when the prompt is not already up.
  if (screen.queryByText(/This terminal/) === null) {
    await act(async () => {
      fireEvent.click(screen.getAllByText(name)[0]);
      await flush();
    });
  }
  await act(async () => {
    fireEvent.click(screen.getByText(/This terminal/));
    await flush();
  });
}

beforeEach(() => {
  busy.paneBusy.mockReset();
  busy.paneBusy.mockImplementation(async () => null);
  tauri.ptyWrites.length = 0;
  tauri.fileWrites.length = 0;
  tauri.ready = [];
  tauri.neverReady = false;
  tauri.failWrite = false;
  tauri.events.length = 0;
  tauri.ptyOpen = (id) => useTabStore.getState().tabs.some((t) => allTabPanes(t).some((p) => p.ptyId === id));
  useSettingsStore.getState().setDefaultProvider("claude");
});

describe("AgentPicker", () => {
  it("lists one row per CLI, the default first, and no profile or category", async () => {
    await renderPicker();
    const names = screen.getAllByTestId("agent-row").map((r) => r.querySelector("[data-testid='agent-name']")?.textContent);
    expect(names).toEqual(PROVIDERS.map((p) => p.name));
    expect(screen.getByPlaceholderText("Search CLIs...")).toBeTruthy();
    expect(screen.getByText("4 CLIs")).toBeTruthy();
  });

  it("filters the CLIs by name or binary", async () => {
    await renderPicker();
    fireEvent.change(screen.getByPlaceholderText("Search CLIs..."), { target: { value: "olla" } });
    expect(screen.getAllByTestId("agent-row").map((r) => r.querySelector("[data-testid='agent-name']")?.textContent)).toEqual(["Ollama"]);
    fireEvent.change(screen.getByPlaceholderText("Search CLIs..."), { target: { value: "nothing-like-this" } });
    expect(screen.getByText("No matching CLIs")).toBeTruthy();
  });

  it("writes the plain claude launch into the PTY", async () => {
    await renderPicker();
    attachPty(11);
    await clickRow("Claude");
    await waitFor(() => expect(tauri.ptyWrites.length).toBe(1));
    expect(tauri.ptyWrites[0]).toEqual({ id: 11, text: `claude ${SETTINGS}\r` });
    expect(tauri.fileWrites).toEqual([]);
  });

  it("launches codex as the plain CLI, and makes it the default", async () => {
    await renderPicker();
    attachPty(12);
    await clickRow("Codex");
    await waitFor(() => expect(tauri.ptyWrites.length).toBe(1));
    expect(tauri.ptyWrites[0]).toEqual({ id: 12, text: "codex\r" });
    expect(useSettingsStore.getState().defaultProvider).toBe("codex");
  });

  it("This terminal waits for the shell before typing", async () => {
    const start = vi.spyOn(useAgentTrackerStore.getState(), "startSession");
    start.mockClear();
    // Its own tab, so closing it below leaves another.
    act(() => { useTabStore.getState().addTab("Fresh"); });
    attachPty(7);
    tauri.ready = [false, true, true];
    await renderPicker();
    await clickRow("Claude");
    for (let i = 0; i < 100 && tauri.ptyWrites.length === 0; i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    }
    expect(tauri.events).toEqual(["ready:7:false", "ready:7:true", "ready:7:true", "write:7"]);
    expect(tauri.ptyWrites).toHaveLength(1);
    expect(tauri.ptyWrites[0]).toEqual({ id: 7, text: `claude ${SETTINGS}\r` });
    expect(start).toHaveBeenCalledTimes(1);
    cleanup();

    // The pane is closed while the picker waits: nothing is typed, no session
    // starts, and the picker stays open saying why, so the user can retry.
    start.mockClear();
    const onClose = vi.fn();
    tauri.ptyWrites.length = 0;
    tauri.events.length = 0;
    tauri.neverReady = true;
    let tabId = "";
    act(() => { tabId = useTabStore.getState().addTab("Closing"); });
    attachPty(8);
    await renderPicker(onClose);
    await clickRow("Claude");
    for (let i = 0; i < 100 && !tauri.events.includes("ready:8:false"); i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    }
    expect(tauri.events).toContain("ready:8:false");
    act(() => { useTabStore.getState().closeTab(tabId); });
    for (let i = 0; i < 100 && !tauri.events.includes("ready:8:null"); i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    expect(tauri.ptyWrites).toEqual([]);
    expect(start).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("The terminal changed before the agent was typed; nothing was started."),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getAllByText("Claude").length).toBeGreaterThan(0);
  }, 20_000);

  it("clears a stale launch error when the next attempt starts", async () => {
    await renderPicker();
    attachPty(15);
    tauri.failWrite = true;
    await clickRow("Claude");
    // waitFor, not a bare assertion: the launch awaits the rules and the line
    // editor before the write fails, which one flush does not always cover.
    await waitFor(() => expect(screen.queryByRole("alert")).toBeTruthy());

    tauri.failWrite = false;
    await clickRow("Claude");
    await waitFor(() => expect(screen.queryByRole("alert")).toBe(null));
  });
});

describe("AgentPicker over a busy pane", () => {
  /** paneBusy as the real decision makes it for a Hermes or an Ollama pane. */
  const asPane = (kind: "hermes" | "ollama") => async (paneId: string) => {
    const ollama: Fg = { kind: "busy", label: "ollama", names: ["ollama", "ollama"] };
    return decideBusy({
      sessions: kind === "hermes"
        ? [{ paneId, provider: "hermes", agentName: "Hermes Architect", status: "running" }]
        : [{ paneId, provider: "ollama", agentName: "Ollama Developer", status: "completed" }],
      sample: async () => (kind === "ollama" ? ollama : { kind: "shell" }),
      wait: async () => {},
      fallback: () => null,
    });
  };
  const thisTerminal = () => screen.getByText(/This terminal/).closest("button") as HTMLButtonElement;
  const newTab = () => screen.getByText(/New tab/).closest("button") as HTMLButtonElement;
  const pick = async (name: string) => {
    await act(async () => {
      fireEvent.click(screen.getAllByText(name)[0]);
      await flush();
    });
  };
  const input = () => screen.getByPlaceholderText("Search CLIs...");

  it("a busy or unchecked pane is never offered as This terminal, whatever the provider", async () => {
    // Still checking: not offered, and C does nothing.
    let answer: (v: string | null) => void = () => {};
    busy.paneBusy.mockImplementation(() => new Promise((r) => { answer = r; }));
    await renderPicker();
    attachPty(21);
    await pick("Claude");
    expect(thisTerminal().disabled).toBe(true);
    await act(async () => {
      fireEvent.keyDown(input(), { key: "c" });
      await flush();
    });
    expect(tauri.ptyWrites).toHaveLength(0);
    expect(tauri.fileWrites).toHaveLength(0);
    // The check answers: free.
    await act(async () => {
      answer(null);
      await flush();
    });
    expect(thisTerminal().disabled).toBe(false);
    expect(thisTerminal().getAttribute("aria-pressed")).toBe("true");
  });

  for (const kind of ["hermes", "ollama"] as const) {
    it(`preselects New tab over a ${kind} pane`, async () => {
      busy.paneBusy.mockImplementation(asPane(kind));
      await renderPicker();
      attachPty(22);
      await pick("Claude");
      expect(thisTerminal().disabled).toBe(true);
      expect(newTab().getAttribute("aria-pressed")).toBe("true");
      expect(thisTerminal().getAttribute("aria-pressed")).toBe("false");
    });
  }

  it("Enter on This terminal over a busy pane types nothing", async () => {
    busy.paneBusy.mockImplementation(asPane("hermes"));
    await renderPicker();
    attachPty(23);
    const paneId = useTabStore.getState().getActivePane()!.id;
    const sessionsBefore = useAgentTrackerStore.getState().sessions.filter((s) => s.paneId === paneId).length;
    await pick("Claude");
    // React 19 drops onMouseEnter on a disabled button, so hovering it does not
    // make it the target.
    fireEvent.mouseEnter(thisTerminal());
    expect(thisTerminal().getAttribute("aria-pressed")).toBe("false");

    // The way "current" is still reached over a busy pane: it was free when
    // the picker asked, and an agent started in it before Enter.
    await act(async () => {
      fireEvent.click(screen.getByText(/Back \(Esc\)/));
      await flush();
    });
    busy.paneBusy.mockImplementationOnce(async () => null);
    await pick("Claude");
    fireEvent.mouseEnter(thisTerminal());
    expect(thisTerminal().getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      fireEvent.keyDown(input(), { key: "Enter" });
      await flush();
    });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(
      "This terminal is running Hermes Architect. Choose New tab.",
    ));
    expect(tauri.ptyWrites).toHaveLength(0);
    expect(useAgentTrackerStore.getState().sessions.filter((s) => s.paneId === paneId)).toHaveLength(sessionsBefore);
  });
});

describe("AgentPicker typing into This terminal", () => {
  it("free at the check, a job in front for the whole wait: nothing typed, no session", async () => {
    // An rc that ends in `tmux attach`: the pane is free when the picker asks,
    // tmux comes to the front during the wait, and the line editor never
    // comes up. After the 10 s cap the pane is asked again, and is busy.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const start = vi.spyOn(useAgentTrackerStore.getState(), "startSession");
      start.mockClear();
      const onClose = vi.fn();
      act(() => { useTabStore.getState().addTab("Race"); });
      attachPty(41);
      let calls = 0;
      busy.paneBusy.mockImplementation(async () => (calls++ < 2 ? null : "tmux"));
      tauri.neverReady = true;
      await renderPicker(onClose);
      await clickRow("Claude");
      await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(tauri.ptyWrites).toEqual([]);
      expect(start).not.toHaveBeenCalled();
      // Asked when picked, at the launch check, and once more just before typing.
      expect(calls).toBe(3);
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole("alert").textContent).toBe("This terminal is running tmux. Choose New tab.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("dt1b_agent_picker_says_why", async () => {
    // Story DT1b: a tab that runs a saved connection is signed in to another
    // machine, so the agent is not typed there.
    const start = vi.spyOn(useAgentTrackerStore.getState(), "startSession");
    start.mockClear();
    const onClose = vi.fn();
    act(() => { useTabStore.getState().addTab("prod-db", undefined, { connection: "c1" }); });
    attachPty(43);
    markConnectionPty(43);
    try {
      await renderPicker(onClose);
      await clickRow("Claude");
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toBe("This tab is signed in to another machine. Choose New tab."),
      );
      expect(tauri.ptyWrites).toEqual([]);
      expect(start).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      clearConnectionPty(43);
    }
  });

  it("a write that fails starts no session", async () => {
    const start = vi.spyOn(useAgentTrackerStore.getState(), "startSession");
    start.mockClear();
    const onClose = vi.fn();
    act(() => { useTabStore.getState().addTab("Write fails"); });
    attachPty(42);
    tauri.failWrite = true;
    await renderPicker(onClose);
    await clickRow("Claude");
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("The agent could not be typed into this terminal; nothing was started."),
    );
    expect(start).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
