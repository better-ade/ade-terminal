import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Story DT1b: a tab that runs a saved connection is signed in to another
 * machine. Only what the user types or sends goes there: an app write
 * (`writePty` with no `userSend`) to a marked PTY is refused, says so in a
 * toast, and rejects with `ConnectionPaneError`. The user's sends pass
 * `{ userSend: true }`, and the terminal's own keys (`writePtyInput`) pass.
 */

const io = vi.hoisted(() => ({ writes: [] as { id: number; text: string }[], invoked: [] as string[] }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    io.invoked.push(cmd);
    if (cmd === "write_pty") {
      io.writes.push({ id: Number(args.id), text: new TextDecoder().decode(new Uint8Array(args.data as number[])) });
      return null;
    }
    // A line editor that is up at once: typeWhenReady goes straight to its write.
    if (cmd === "pty_line_editor_ready") return true;
    throw new Error(`unexpected ${cmd}`);
  }),
}));
vi.mock("../../hooks/useTerminal", () => ({ destroyInstance: vi.fn(), paneBusy: async () => null }));

import {
  CONNECTION_MESSAGE,
  ConnectionPaneError,
  clearConnectionPty,
  markConnectionPty,
  sendToActiveTerminal,
  typeWhenReady,
  writePty,
  writePtyInput,
} from "../terminalCommands";
import { useTabStore, ownViewOnly, type Tab } from "../../stores/tabStore";

let toasts: { title: string; body: string }[] = [];
const onToast = (e: Event) => toasts.push((e as CustomEvent).detail);

beforeEach(() => {
  io.writes.length = 0;
  io.invoked.length = 0;
  toasts = [];
  window.addEventListener("agent-notification", onToast);
  const a: Tab = { id: "a", name: "prod-db", ...ownViewOnly({ type: "pane", pane: { id: "a1", ptyId: 51, connection: "c1" } }, "a1") };
  useTabStore.setState({ tabs: [a], activeTabId: "a", closedTabs: [] });
  markConnectionPty(51);
});

afterEach(() => {
  window.removeEventListener("agent-notification", onToast);
  clearConnectionPty(51);
});

describe("story DT1b: a connection tab is the user's alone", () => {
  it("dt1b_agent_write_refused", async () => {
    await expect(writePty(51, "rm -rf build\r")).rejects.toBeInstanceOf(ConnectionPaneError);
    expect(io.invoked).toEqual([]);
    expect(toasts).toEqual([{ title: "Not sent", body: CONNECTION_MESSAGE }]);
    expect(CONNECTION_MESSAGE).toBe("This tab is signed in to another machine. Only what you type or send goes there.");

    // The same call to an unmarked PTY writes, with no toast.
    await writePty(52, "ls\r");
    expect(io.writes).toEqual([{ id: 52, text: "ls\r" }]);
    expect(toasts).toHaveLength(1);

    // Cleared, the PTY takes app writes again.
    clearConnectionPty(51);
    await writePty(51, "ls\r");
    expect(io.writes).toEqual([{ id: 52, text: "ls\r" }, { id: 51, text: "ls\r" }]);
  });

  it("dt1b_user_send_goes_through", async () => {
    await writePty(51, "select 1;\r", { userSend: true });
    expect(io.invoked).toEqual(["write_pty"]);
    expect(io.writes).toEqual([{ id: 51, text: "select 1;\r" }]);
    expect(toasts).toEqual([]);

    // The terminal's own keys.
    await writePtyInput(51, "q");
    expect(io.writes).toEqual([{ id: 51, text: "select 1;\r" }, { id: 51, text: "q" }]);
    expect(toasts).toEqual([]);
  });

  it("dt1b_send_to_active_terminal_false", async () => {
    expect(await sendToActiveTerminal("forge init my-contracts", true)).toBe(false);
    expect(await sendToActiveTerminal("forge init my-contracts", false)).toBe(false);
    expect(io.writes).toEqual([]);

    await expect(typeWhenReady(51, "claude", () => true, async () => true)).rejects.toBeInstanceOf(ConnectionPaneError);
    expect(io.writes).toEqual([]);
    expect(io.invoked).not.toContain("write_pty");
  });
});
