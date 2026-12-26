import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, cleanup, within } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import IntegrationsPanel from "../IntegrationsPanel";

/** Made up: no test holds a real value. */
const VALUE = "sentinel-not-a-real-key-7f3a";
const OTHER = "sentinel-second-value-91bc";

type Reply = (name: string) => Promise<unknown>;

const tauri = vi.hoisted(() => ({
  calls: [] as { command: string; args: Record<string, unknown> }[],
  reveal: null as unknown as (name: string) => Promise<unknown>,
  copy: null as unknown as (name: string) => Promise<unknown>,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    tauri.calls.push({ command, args });
    switch (command) {
      case "project_root":
        return "/r";
      case "mcp_list":
        return {};
      case "vault_list":
        return [
          { name: "TOKEN_A", note: "first", updatedAt: 1 },
          { name: "TOKEN_B", note: "", updatedAt: 2 },
        ];
      case "check_command_exists":
        return "/usr/bin/x";
      case "vault_delete":
        return null;
      case "vault_reveal":
        return tauri.reveal(args.name as string);
      case "vault_copy":
        return tauri.copy(args.name as string);
      default:
        throw new Error(`unexpected command: ${command}`);
    }
  }),
}));

const values: Record<string, string> = { TOKEN_A: VALUE, TOKEN_B: OTHER };
const answer: Reply = async (name) => values[name];
const called = (command: string) => tauri.calls.filter((c) => c.command === command);

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function renderPanel(onClose = () => {}) {
  const view = render(<IntegrationsPanel cwd="/r/app" initialTab="secrets" onClose={onClose} />);
  await settle();
  return view;
}

const row = (name: string) => within(screen.getByText(name, { selector: "code" }).closest("li")!);

async function press(name: string, button: string) {
  fireEvent.click(row(name).getByRole("button", { name: button }));
  await settle();
}

const shown = () => document.body.textContent!.includes(VALUE);

const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

function setVisibility(state: "hidden" | "visible") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  fireEvent(document, new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  tauri.calls.length = 0;
  tauri.reveal = answer;
  tauri.copy = async () => null;
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  setVisibility("visible");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Secrets: reveal", () => {
  it("sv_masked_and_unread_by_default", async () => {
    await renderPanel();
    expect(called("vault_reveal")).toHaveLength(0);
    expect(called("vault_copy")).toHaveLength(0);
    for (const name of ["TOKEN_A", "TOKEN_B"]) {
      expect(row(name).getByText("••••••••")).toBeTruthy();
      expect(row(name).getByRole("button", { name: "Reveal" })).toBeTruthy();
      expect(row(name).getByRole("button", { name: "Copy" })).toBeTruthy();
    }
    expect(shown()).toBe(false);
  });

  it("sv_reveals_one_at_a_time", async () => {
    await renderPanel();
    await press("TOKEN_A", "Reveal");
    expect(row("TOKEN_A").getByText(VALUE)).toBeTruthy();
    expect(called("vault_reveal").map((c) => c.args)).toEqual([{ name: "TOKEN_A" }]);
    await press("TOKEN_B", "Reveal");
    expect(shown()).toBe(false);
    expect(row("TOKEN_B").getByText(OTHER)).toBeTruthy();
  });

  it("sv_value_is_a_text_node_only", async () => {
    await renderPanel();
    await press("TOKEN_A", "Reveal");
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      for (const attribute of Array.from(el.attributes)) expect(attribute.value).not.toContain(VALUE);
      if (el instanceof HTMLInputElement) expect(el.value).not.toContain(VALUE);
    }
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(VALUE);
  });

  it("sv_revealed_text_cannot_be_selected_copied_or_dragged", async () => {
    await renderPanel();
    await press("TOKEN_A", "Reveal");
    const value = screen.getByText(VALUE);
    for (const type of ["copy", "cut", "dragstart"]) {
      expect(fireEvent(value, new Event(type, { bubbles: true, cancelable: true })), type).toBe(false);
    }
    expect(value.getAttribute("draggable")).toBe("false");
    expect(value.className).toBe("vault-value");
    const css = readFileSync(resolve(__dirname, "../../index.css"), "utf8");
    const rule = css.match(/\.vault-value\s*\{[^}]*\}/)![0];
    expect(rule).toContain("user-select: none");
    expect(rule).toContain("-webkit-user-select: none");
  });

  it("sv_remasks after 30 s", async () => {
    await renderPanel();
    await press("TOKEN_A", "Reveal");
    await pass(29_000);
    expect(shown()).toBe(true);
    await pass(1_000);
    expect(shown()).toBe(false);
  });

  it("sv_remasks by the wall clock when the timer slept, and when the clock goes back", async () => {
    await renderPanel();
    for (const jump of [8 * 3600_000, -3600_000]) {
      await press("TOKEN_A", "Reveal");
      vi.setSystemTime(Date.now() + jump);
      await pass(1_000);
      expect(shown(), String(jump)).toBe(false);
    }
  });

  const triggers: [string, () => unknown][] = [
    ["window blur", () => fireEvent(window, new Event("blur"))],
    ["the page hidden", () => setVisibility("hidden")],
    ["Hide", () => press("TOKEN_A", "Hide")],
    ["a tab change", () => fireEvent.click(screen.getByRole("tab", { name: "MCP library" }))],
    ["Replace", () => press("TOKEN_A", "Replace")],
    ["Delete, even when not confirmed", () => {
      vi.spyOn(window, "confirm").mockReturnValue(false);
      return press("TOKEN_A", "Delete");
    }],
    ["another row's Delete", () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      return press("TOKEN_B", "Delete");
    }],
    ["another reveal", () => press("TOKEN_B", "Reveal")],
  ];

  it.each(triggers)("sv_remasks on %s", async (_label, trigger) => {
    await renderPanel();
    await press("TOKEN_A", "Reveal");
    expect(shown()).toBe(true);
    await act(async () => {
      await trigger();
    });
    await settle();
    expect(shown()).toBe(false);
  });

  it("sv_remasks when Esc or the close button closes the panel", async () => {
    for (const close of [
      () => fireEvent.keyDown(window, { key: "Escape" }),
      () => fireEvent.click(screen.getByRole("button", { name: "Close integrations" })),
    ]) {
      let view: ReturnType<typeof render> | undefined;
      view = await renderPanel(() => view!.unmount());
      await press("TOKEN_A", "Reveal");
      act(() => void close());
      expect(shown()).toBe(false);
    }
  });

  const interrupted: [string, () => unknown][] = [
    ["window blur", () => fireEvent(window, new Event("blur"))],
    ["the page hidden", () => setVisibility("hidden")],
    ["a tab change and back", async () => {
      fireEvent.click(screen.getByRole("tab", { name: "MCP library" }));
      fireEvent.click(screen.getByRole("tab", { name: /^Secrets/ }));
    }],
    ["Replace", () => press("TOKEN_A", "Replace")],
    ["Delete", () => {
      vi.spyOn(window, "confirm").mockReturnValue(false);
      return press("TOKEN_A", "Delete");
    }],
    ["a changed list", () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      return press("TOKEN_B", "Delete");
    }],
  ];

  it.each(interrupted)("sv_stale_read_is_not_shown after %s", async (_label, interrupt) => {
    let resolveRead!: (value: string) => void;
    tauri.reveal = () => new Promise((r) => (resolveRead = r as (value: string) => void));
    await renderPanel();
    await press("TOKEN_A", "Reveal");
    // Not wrapped in one act: each step must render, or two tab clicks batch into none.
    await interrupt();
    await act(async () => resolveRead(VALUE));
    await settle();
    expect(shown()).toBe(false);
  });

  it("sv_stale_read_is_not_shown: A asked first and answered last", async () => {
    const waiting: Record<string, (value: string) => void> = {};
    tauri.reveal = (name) => new Promise((r) => (waiting[name] = r as (value: string) => void));
    await renderPanel();
    await press("TOKEN_A", "Reveal");
    await press("TOKEN_B", "Reveal");
    await act(async () => waiting.TOKEN_B(OTHER));
    await act(async () => waiting.TOKEN_A(VALUE));
    await settle();
    expect(shown()).toBe(false);
    expect(row("TOKEN_B").getByText(OTHER)).toBeTruthy();
  });

  it("sv_failure_stays_masked", async () => {
    tauri.reveal = async () => {
      throw "TOKEN_A isn't in the system keychain.";
    };
    await renderPanel();
    await press("TOKEN_A", "Reveal");
    expect(screen.getByRole("alert").textContent).toBe("TOKEN_A isn't in the system keychain.");
    expect(row("TOKEN_A").getByText("••••••••")).toBeTruthy();
    expect(row("TOKEN_A").getByRole("button", { name: "Reveal" })).toBeTruthy();
  });
});

describe("Secrets: copy", () => {
  it("sv_copy_never_calls_vault_get", async () => {
    await renderPanel();
    await press("TOKEN_A", "Copy");
    expect(called("vault_copy").map((c) => c.args)).toEqual([{ name: "TOKEN_A" }]);
    expect(called("vault_reveal")).toHaveLength(0);
    expect(called("vault_get")).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toBe("Copied TOKEN_A. Clears in 30 s.");
  });

  it("sv_failure_stays_masked: a copy that fails says why", async () => {
    tauri.copy = async () => {
      throw "TOKEN_A couldn't be copied: the clipboard isn't available.";
    };
    await renderPanel();
    await press("TOKEN_A", "Copy");
    expect(screen.getByRole("alert").textContent).toBe("TOKEN_A couldn't be copied: the clipboard isn't available.");
    expect(screen.queryByText("Copied TOKEN_A. Clears in 30 s.")).toBeNull();
  });
});

describe("Secrets: copies pressed close together", () => {
  /** A clipboard whose writes land only when the test lets them, in any order. */
  function slowClipboard() {
    const board = { holds: "", waiting: new Map<string, (fail?: string) => void>() };
    tauri.copy = (name) =>
      new Promise((resolve, reject) => {
        board.waiting.set(name, (fail) => {
          if (fail) return reject(fail);
          board.holds = name;
          resolve(null);
        });
      });
    return board;
  }

  /** Lets one write land, if its command has been sent. */
  async function land(board: ReturnType<typeof slowClipboard>, name: string, fail?: string) {
    const release = board.waiting.get(name);
    board.waiting.delete(name);
    release?.(fail);
    await settle();
  }

  it("sv_copy_last_press_wins: the clipboard and the notice name the last one pressed", async () => {
    const board = slowClipboard();
    await renderPanel();
    await press("TOKEN_B", "Copy");
    await press("TOKEN_A", "Copy");
    // The second press would be quicker in the backend: its write lands first if it was sent.
    await land(board, "TOKEN_A");
    await land(board, "TOKEN_B");
    await land(board, "TOKEN_A");
    expect(board.holds).toBe("TOKEN_A");
    expect(screen.getByRole("status").textContent).toBe("Copied TOKEN_A. Clears in 30 s.");
  });

  it("sv_copy_one_at_a_time: still so after the tab was left and reopened", async () => {
    const board = slowClipboard();
    await renderPanel();
    await press("TOKEN_B", "Copy");
    await act(async () => void fireEvent.click(screen.getByRole("tab", { name: /MCP/ })));
    await settle();
    await act(async () => void fireEvent.click(screen.getByRole("tab", { name: /Secrets/ })));
    await settle();
    await press("TOKEN_A", "Copy");
    expect(called("vault_copy").map((c) => c.args)).toEqual([{ name: "TOKEN_B" }]);
    await land(board, "TOKEN_B");
    await land(board, "TOKEN_A");
    expect(board.holds).toBe("TOKEN_A");
    expect(screen.getByRole("status").textContent).toBe("Copied TOKEN_A. Clears in 30 s.");
  });

  it("sv_copy_failure_does_not_stall: the next copy still runs", async () => {
    const board = slowClipboard();
    await renderPanel();
    await press("TOKEN_B", "Copy");
    await press("TOKEN_A", "Copy");
    await land(board, "TOKEN_B", "TOKEN_B couldn't be copied: the clipboard isn't available.");
    await land(board, "TOKEN_A");
    expect(board.holds).toBe("TOKEN_A");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Copied TOKEN_A. Clears in 30 s.");
  });
});

describe("Secrets: where a value may go", () => {
  it("sv_no_value_in_logs_toasts_storage", async () => {
    const said: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void said.push(args.map(String)));
    }
    const toast = (e: Event) => said.push((e as CustomEvent).detail);
    window.addEventListener("agent-notification", toast);
    await renderPanel();
    const sweep = () => {
      said.push(document.body.innerHTML);
      said.push({ ...localStorage }, { ...sessionStorage });
      said.push(tauri.calls);
    };

    await press("TOKEN_A", "Copy");
    await press("TOKEN_A", "Reveal");
    await press("TOKEN_A", "Hide");
    sweep();
    tauri.reveal = async () => {
      throw "TOKEN_A isn't readable text.";
    };
    tauri.copy = async () => {
      throw "TOKEN_A isn't readable text.";
    };
    await press("TOKEN_A", "Reveal");
    await press("TOKEN_A", "Copy");
    sweep();

    window.removeEventListener("agent-notification", toast);
    expect(JSON.stringify(said)).not.toContain(VALUE);
    expect(called("log_error")).toHaveLength(0);
  });

  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      if (e.name === "__tests__") return [];
      const path = resolve(dir, e.name);
      return e.isDirectory() ? sources(path) : /\.tsx?$/.test(e.name) ? [path] : [];
    });

  it("sv_only_the_secrets_tab_reads_a_value", () => {
    const files = sources(resolve(__dirname, "../.."));
    const using = (word: string) => files.filter((f) => readFileSync(f, "utf8").includes(word)).map((f) => f.split("/").pop());
    expect(files.length).toBeGreaterThan(50);
    expect(using("vault_reveal")).toEqual(["SecretRows.tsx"]);
    expect(using("vault_copy")).toEqual(["SecretRows.tsx"]);
    expect(using("vault_get")).toEqual([]);
  });
});
