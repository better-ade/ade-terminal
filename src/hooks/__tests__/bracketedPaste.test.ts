import { describe, expect, it, vi } from "vitest";

/**
 * Story CT10: Code trail's Send to terminal types a multi-line prompt only into
 * a pane whose program has turned bracketed paste on; there a newline is text,
 * not Enter. `bracketedPasteOn` reads that mode from the pane's xterm.
 */

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class { onmessage: unknown = null; } }));

import { bracketedPasteOn, __setInstanceForTests } from "../useTerminal";

type Inst = Parameters<typeof __setInstanceForTests>[1];
const withMode = (on: boolean) => ({ term: { modes: { bracketedPasteMode: on } } }) as unknown as Inst;

describe("ct10_send_terminal_no_enter: bracketedPasteOn", () => {
  it("is the pane's xterm mode, and null for a pane with no terminal", () => {
    __setInstanceForTests("ct10-on", withMode(true));
    __setInstanceForTests("ct10-off", withMode(false));
    expect(bracketedPasteOn("ct10-on")).toBe(true);
    expect(bracketedPasteOn("ct10-off")).toBe(false);
    expect(bracketedPasteOn("ct10-none")).toBeNull();
  });
});
