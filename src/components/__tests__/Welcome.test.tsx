import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The tool check is IPC only: `check_command_exists` resolves a path when the
// command is installed and rejects when it is not (or the call itself fails).
const tauri = vi.hoisted(() => ({
  checks: [] as string[],
  found: new Set<string>(["git"]),
  ipcError: new Set<string>(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    if (command !== "check_command_exists") throw new Error(`unexpected command: ${command}`);
    const name = String(args.command);
    tauri.checks.push(name);
    if (tauri.ipcError.has(name)) throw new Error("IPC failure");
    if (tauri.found.has(name)) return `/usr/bin/${name}`;
    throw new Error(`${name} not found`);
  }),
}));

// The folder picker is native: the test answers it.
const picker = vi.hoisted(() => ({ picked: "/Users/testuser/code/shop" as string | null }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => picker.picked) }));

// Opening the picked folder is the New tab dialog's own action; record it.
vi.mock("../../lib/newTab", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/newTab")>()),
  openProjectTab: vi.fn(async () => {}),
}));

vi.mock("../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async () => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  detachInstance: vi.fn(),
}));

Element.prototype.scrollIntoView = vi.fn();

import Welcome from "../Welcome";
import NewTabDialog from "../NewTabDialog";
import CommandPalette from "../CommandPalette";
import { open } from "@tauri-apps/plugin-dialog";
import { openProjectTab } from "../../lib/newTab";
import { WELCOME_DONE_KEY } from "../../lib/welcome";

const card = () => screen.queryByRole("dialog", { name: "Welcome" });
const tourShown = () => screen.queryByText("Skip tour") !== null;
const done = () => localStorage.getItem(WELCOME_DONE_KEY);
const row = (name: string) => screen.getByRole("listitem", { name });

const writeText = vi.fn(async () => {});

beforeEach(() => {
  localStorage.clear();
  tauri.checks = [];
  tauri.found = new Set(["git"]);
  tauri.ipcError = new Set();
  picker.picked = "/Users/testuser/code/shop";
  vi.mocked(open).mockClear();
  vi.mocked(openProjectTab).mockClear();
  writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

describe("d1_welcome_first_launch", () => {
  it("shows the Welcome card, not the Tour's first card, when the done key is unset", async () => {
    render(<Welcome />);
    await waitFor(() => expect(card()).toBeTruthy());
    expect(tourShown()).toBe(false);
    expect(screen.queryByText("Welcome to Better Terminal")).toBeNull();
  });

  it("shows neither when the done key is set", async () => {
    localStorage.setItem(WELCOME_DONE_KEY, "true");
    render(<Welcome />);
    await act(async () => {});
    expect(card()).toBeNull();
    expect(tourShown()).toBe(false);
    expect(tauri.checks).toEqual([]);
  });
});

describe("d1_welcome_actions", () => {
  it("Open a project runs the New tab dialog's Open project action, and sets the done key", async () => {
    // The dialog's Open project, for reference.
    const { unmount } = render(<NewTabDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("option", { name: /Open project/ }));
    await waitFor(() => expect(openProjectTab).toHaveBeenCalledWith("/Users/testuser/code/shop"));
    const dialogPicker = vi.mocked(open).mock.calls[0];
    unmount();
    vi.mocked(open).mockClear();
    vi.mocked(openProjectTab).mockClear();

    render(<Welcome />);
    await waitFor(() => expect(card()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Open a project" }));
    await waitFor(() => expect(openProjectTab).toHaveBeenCalledWith("/Users/testuser/code/shop"));
    expect(vi.mocked(open).mock.calls).toEqual([dialogPicker]);
    expect(card()).toBeNull();
    expect(done()).toBe("true");
  });

  it("Open a project with the picker cancelled opens nothing, and still sets the done key", async () => {
    picker.picked = null;
    render(<Welcome />);
    await waitFor(() => expect(card()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Open a project" }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(openProjectTab).not.toHaveBeenCalled();
    expect(done()).toBe("true");
  });

  it("Take the tour shows Tour step 1 and sets the done key", async () => {
    render(<Welcome />);
    await waitFor(() => expect(card()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Take the tour" }));
    expect(card()).toBeNull();
    expect(screen.getByText("Welcome to Better Terminal")).toBeTruthy();
    expect(screen.getByText("1/8")).toBeTruthy();
    expect(done()).toBe("true");
    // Skipping the tour closes it.
    fireEvent.click(screen.getByText("Skip tour"));
    expect(tourShown()).toBe(false);
  });

  it("Not now hides the card and sets the done key", async () => {
    render(<Welcome />);
    await waitFor(() => expect(card()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(card()).toBeNull();
    expect(tourShown()).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(done()).toBe("true");
  });
});

describe("d1_tool_check", () => {
  it("lists git found and claude, gh missing with their install commands", async () => {
    tauri.ipcError = new Set(["gh"]); // an IPC error reads as missing
    render(<Welcome />);
    await waitFor(() => expect(within(row("gh")).getByText("missing")).toBeTruthy());
    expect(tauri.checks.sort()).toEqual(["claude", "gh", "git"]);

    expect(within(row("git")).getByText("found")).toBeTruthy();
    expect(within(row("git")).queryByText("xcode-select --install")).toBeNull();
    expect(within(row("git")).queryByRole("button", { name: /Copy/ })).toBeNull();

    expect(within(row("claude")).getByText("missing")).toBeTruthy();
    expect(within(row("claude")).getByText("npm install -g @anthropic-ai/claude-code")).toBeTruthy();
    expect(within(row("claude")).getByText(/needed for agents/)).toBeTruthy();

    expect(within(row("gh")).getByText("brew install gh")).toBeTruthy();
    expect(within(row("gh")).getByText(/optional/)).toBeTruthy();

    expect(screen.getAllByText("found")).toHaveLength(1);
    expect(screen.getAllByText("missing")).toHaveLength(2);

    fireEvent.click(within(row("claude")).getByRole("button", { name: /Copy/ }));
    expect(writeText).toHaveBeenCalledWith("npm install -g @anthropic-ai/claude-code");
  });

  it("git missing shows its install command", async () => {
    tauri.found = new Set(["claude", "gh"]);
    render(<Welcome />);
    await waitFor(() => expect(within(row("git")).getByText("missing")).toBeTruthy());
    expect(within(row("git")).getByText("xcode-select --install")).toBeTruthy();
    expect(screen.getAllByText("found")).toHaveLength(2);
  });

  it("Check again runs the three checks once more and shows the new result", async () => {
    render(<Welcome />);
    await waitFor(() => expect(within(row("claude")).getByText("missing")).toBeTruthy());
    expect(tauri.checks).toHaveLength(3);
    tauri.found = new Set(["git", "claude"]);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(within(row("claude")).getByText("found")).toBeTruthy());
    expect(tauri.checks).toHaveLength(6);
    expect(tauri.checks.slice(3).sort()).toEqual(["claude", "gh", "git"]);
  });
});

describe("d1_keys_stay_free", () => {
  it("Enter and Escape typed while focus is outside the card do nothing to it", async () => {
    const terminal = document.createElement("textarea");
    terminal.className = "xterm-helper-textarea";
    document.body.appendChild(terminal);
    try {
      render(<Welcome />);
      await waitFor(() => expect(card()).toBeTruthy());
      terminal.focus();
      fireEvent.keyDown(terminal, { key: "Enter" });
      fireEvent.keyDown(terminal, { key: "Escape" });
      fireEvent.keyDown(window, { key: "Escape" });
      await act(async () => {});
      expect(card()).toBeTruthy();
      expect(open).not.toHaveBeenCalled();
      expect(done()).toBeNull();
    } finally {
      terminal.remove();
    }
  });

  it("Escape on the card closes it; Enter on the card opens a project", async () => {
    render(<Welcome />);
    await waitFor(() => expect(card()).toBeTruthy());
    fireEvent.keyDown(card()!, { key: "Escape" });
    expect(card()).toBeNull();
    expect(done()).toBe("true");

    localStorage.clear();
    act(() => { window.dispatchEvent(new CustomEvent("show-welcome")); });
    await waitFor(() => expect(card()).toBeTruthy());
    fireEvent.keyDown(card()!, { key: "Enter" });
    await waitFor(() => expect(openProjectTab).toHaveBeenCalledWith("/Users/testuser/code/shop"));
  });
});

describe("d1_palette_replay", () => {
  it("the palette's Show welcome and tour opens the card with the done key already set", async () => {
    localStorage.setItem(WELCOME_DONE_KEY, "true");
    const onClose = vi.fn();
    render(
      <>
        <Welcome />
        <CommandPalette onClose={onClose} onToggleScratchpad={vi.fn()} onOpenAgentPicker={vi.fn()} />
      </>,
    );
    await act(async () => {});
    expect(card()).toBeNull();
    fireEvent.click(screen.getByText("Show welcome and tour"));
    await waitFor(() => expect(card()).toBeTruthy());
    expect(onClose).toHaveBeenCalled();
    expect(tourShown()).toBe(false);
  });
});
