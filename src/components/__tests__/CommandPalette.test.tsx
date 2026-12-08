import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => {
    throw new Error(`unexpected command: ${command}`);
  }),
}));

// The palette asks the active pane for its folder; there is no terminal here.
const pane = vi.hoisted(() => ({ cwd: "/code/shop/src" as string | null, running: new Map<string, string>() }));
vi.mock("../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async () => pane.cwd),
  // For the guarded close: what each pane runs, and every pane has a terminal.
  paneBusy: vi.fn(async (paneId: string) => pane.running.get(paneId) ?? null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
}));

// jsdom has no layout engine, so it doesn't implement scrollIntoView.
// The palette calls it to keep the selected row visible.
Element.prototype.scrollIntoView = vi.fn();

import CommandPalette from "../CommandPalette";
import { shownView, useTabStore } from "../../stores/tabStore";
import ConfirmDialog from "../ConfirmDialog";
import { useGuardedClose } from "../../hooks/useGuardedClose";

const renderPalette = () =>
  render(<CommandPalette onClose={vi.fn()} onToggleScratchpad={vi.fn()} onOpenAgentPicker={vi.fn()} />);

beforeEach(() => {
  localStorage.clear();
  pane.cwd = "/code/shop/src";
});

describe("Close Tab and Close Pane", () => {
  it("close actions go through the confirmation", () => {
    const { activeTabId, tabs } = useTabStore.getState();
    const paneId = shownView(tabs.find((t) => t.id === activeTabId)!).activePaneId;
    const closeTab = vi.spyOn(useTabStore.getState(), "closeTab");
    const closePane = vi.spyOn(useTabStore.getState(), "closePane");
    const tabRequests: unknown[] = [];
    const paneRequests: unknown[] = [];
    const onTab = (e: Event) => tabRequests.push((e as CustomEvent).detail);
    const onPane = (e: Event) => paneRequests.push((e as CustomEvent).detail);
    window.addEventListener("request-close-tab", onTab);
    window.addEventListener("request-close-pane", onPane);
    try {
      const first = renderPalette();
      fireEvent.click(screen.getByText("Close Tab"));
      first.unmount();
      renderPalette();
      fireEvent.click(screen.getByText("Close Pane"));

      expect(tabRequests).toEqual([{ tabId: activeTabId }]);
      expect(paneRequests).toEqual([{ tabId: activeTabId, paneId }]);
      expect(closeTab).not.toHaveBeenCalled();
      expect(closePane).not.toHaveBeenCalled();
      const source = readFileSync(resolve(__dirname, "../CommandPalette.tsx"), "utf8");
      expect(source).not.toMatch(/\.close(Tab|Pane)\(/);
    } finally {
      window.removeEventListener("request-close-tab", onTab);
      window.removeEventListener("request-close-pane", onPane);
      closeTab.mockRestore();
      closePane.mockRestore();
    }
  });
});

describe("TB1 tabs have no close button", () => {
  it("tb_palette_closes: the palette's Close Tab still requests the guarded close of the active tab", () => {
    const { activeTabId } = useTabStore.getState();
    const requests: unknown[] = [];
    const on = (e: Event) => requests.push((e as CustomEvent).detail);
    window.addEventListener("request-close-tab", on);
    try {
      renderPalette();
      fireEvent.click(screen.getByText("Close Tab"));
      expect(requests).toEqual([{ tabId: activeTabId }]);
    } finally {
      window.removeEventListener("request-close-tab", on);
    }
  });
});

describe("Close Pane with sub-terminals", () => {
  /** App's guarded close and its dialog. */
  function Closer() {
    const { confirmDialog, setConfirmDialog } = useGuardedClose();
    return confirmDialog ? (
      <ConfirmDialog
        title={confirmDialog.title}
        message={confirmDialog.message}
        confirmLabel={confirmDialog.confirmLabel}
        onConfirm={confirmDialog.onConfirm}
        onCancel={() => setConfirmDialog(null)}
      />
    ) : null;
  }

  it("Close Pane on a sub-terminal's last pane closes the view", async () => {
    const { activeTabId, addView } = useTabStore.getState();
    const viewId = addView(activeTabId, { name: "dev server", cwd: null, focus: true })!;
    const tab = () => useTabStore.getState().tabs.find((t) => t.id === activeTabId)!;
    const paneId = shownView(tab()).activePaneId;
    pane.running.set(paneId, "node");
    try {
      render(<><Closer /><CommandPalette onClose={vi.fn()} onToggleScratchpad={vi.fn()} onOpenAgentPicker={vi.fn()} /></>);
      fireEvent.click(screen.getByText("Close Pane"));

      // The same confirm as ⌘⇧W: the sub-terminal's.
      await waitFor(() => expect(screen.getByText("Close “dev server”?")).toBeTruthy());
      expect(screen.getByText("It is running a program (node). Closing ends it.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(tab().views[viewId]).toBeUndefined();
      expect(tab().shownView).toBe("own");
    } finally {
      pane.running.clear();
    }
  });
});

describe("dt1_connect_reachable", () => {
  it("dt1_connect_reachable: the palette has Connect…, which asks for Connect and closes", () => {
    const heard = vi.fn();
    window.addEventListener("request-connect", heard);
    try {
      const onClose = vi.fn();
      render(<CommandPalette onClose={onClose} onToggleScratchpad={vi.fn()} onOpenAgentPicker={vi.fn()} />);
      fireEvent.click(screen.getByText("Connect…"));
      expect(heard).toHaveBeenCalledOnce();
      expect(onClose).toHaveBeenCalled();
    } finally {
      window.removeEventListener("request-connect", heard);
    }
  });
});
