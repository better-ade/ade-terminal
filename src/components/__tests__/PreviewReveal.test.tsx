import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Story RF2: the Preview's headers reveal the previewed file in the OS file
 * manager, through RF1's revealPath (`.ade/context/reveal.md`). Popped out it
 * is a text button before "Open in a tab"; docked, an icon button.
 */

// Every function the opener exports is a mock, so "nothing else is called"
// covers all of them, not only the ones named here.
const opener = vi.hoisted(() => ({} as Record<string, ReturnType<typeof vi.fn>>));
vi.mock("@tauri-apps/plugin-opener", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  for (const [name, value] of Object.entries(real)) {
    if (typeof value === "function") opener[name] = vi.fn(async () => {});
  }
  return opener;
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) =>
    command === "read_text_head" ? { text: "fn main() {}\n", size: 13, truncated: false, binary: false, lossy: false } : null),
  Channel: class { onmessage: unknown = null; },
}));
vi.mock("@monaco-editor/react", () => import("../editor/__tests__/monacoStub"));
vi.mock("../editor/monacoSetup", () => ({}));

import PreviewPanel from "../PreviewPanel";
import { stub, findMountedEditor } from "../editor/__tests__/monacoStub";
import { useTabStore } from "../../stores/tabStore";
import { usePreviewPopOut, closePopOut } from "../../lib/previewPopOut";

const FILE = "/r/src/main.rs";
const SIDE_COLUMN = '[role="complementary"][aria-label="Preview"]';
const side = () => document.querySelector<HTMLElement>(SIDE_COLUMN);
const active = () => useTabStore.getState().tabs.find((t) => t.id === useTabStore.getState().activeTabId)!;

const platform = Object.getOwnPropertyDescriptor(Navigator.prototype, "platform");
const setPlatform = (p: string) => Object.defineProperty(navigator, "platform", { value: p, configurable: true });

let toasts: { title: string; body: string }[];
const onToast = (e: Event) => toasts.push((e as CustomEvent).detail);

function setPreview(path: string | null) {
  act(() => {
    const { activeTabId, setPreviewPath } = useTabStore.getState();
    setPreviewPath(activeTabId, path);
  });
}

/** What App does: the pop-out is mounted only while open. */
function PopOutHost() {
  const open = usePreviewPopOut((s) => s.open);
  return open ? <PreviewPanel popOut onClose={closePopOut} /> : null;
}

async function popOut() {
  act(() => usePreviewPopOut.setState({ open: true }));
  render(<PopOutHost />);
  const dialog = await screen.findByRole("dialog", { name: "main.rs" });
  await findMountedEditor();
  return dialog;
}

async function docked(onClose = vi.fn()) {
  render(<PreviewPanel onClose={onClose} />);
  await findMountedEditor();
  return side()!;
}

/** Only revealItemInDir was taken from the opener. */
function onlyRevealed() {
  expect(Object.keys(opener)).toEqual(expect.arrayContaining(["revealItemInDir", "openPath", "openUrl"]));
  for (const [name, fn] of Object.entries(opener)) {
    if (name !== "revealItemInDir") expect(fn, name).not.toHaveBeenCalled();
  }
}

beforeEach(() => {
  setPlatform("MacIntel");
  toasts = [];
  window.addEventListener("agent-notification", onToast);
  for (const fn of Object.values(opener)) {
    fn.mockReset();
    fn.mockImplementation(async () => {});
  }
  stub.reset();
  usePreviewPopOut.setState({ open: false, carriedLive: null });
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
  useTabStore.getState().addTab();
  setPreview(FILE);
});
afterEach(() => {
  window.removeEventListener("agent-notification", onToast);
  cleanup();
  if (platform) Object.defineProperty(navigator, "platform", platform);
});

describe("rf2_popout_reveals", () => {
  it("rf2_popout_reveals: the pop-out's header button reveals the file once, opens nothing, and the dialog stays", async () => {
    const dialog = await popOut();
    const button = within(dialog).getByRole("button", { name: "Reveal in Finder" });
    // The header's text-button look, the label as its title, before "Open in a tab".
    expect(button.className).toBe("ui-popup__btn");
    expect(button.getAttribute("title")).toBe("Reveal in Finder");
    expect(button.textContent).toBe("Reveal in Finder");
    const openInTab = within(dialog).getByRole("button", { name: "Open in a tab" });
    expect(button.compareDocumentPosition(openInTab) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(button);
    await waitFor(() => expect(opener.revealItemInDir).toHaveBeenCalledTimes(1));
    expect(opener.revealItemInDir).toHaveBeenCalledWith(FILE);
    onlyRevealed();
    expect(toasts).toEqual([]);
    expect(usePreviewPopOut.getState().open).toBe(true);
    expect(screen.getByRole("dialog", { name: "main.rs" })).toBe(dialog);
    expect(active().previewPath).toBe(FILE);
  });

  it("rf2_popout_reveals: the Preview goes through revealPath, never the opener", () => {
    const src = readFileSync(resolve(__dirname, "../PreviewPanel.tsx"), "utf8");
    expect(src).not.toContain("plugin-opener");
    expect(src).toMatch(/import \{[^}]*\brevealPath\b[^}]*\} from "\.\.\/lib\/reveal"/);
  });
});

describe("rf2_docked_reveals", () => {
  it("rf2_docked_reveals: the docked header's icon button, named by the label, reveals the same path", async () => {
    const onClose = vi.fn();
    const panel = await docked(onClose);
    const button = within(panel).getByRole("button", { name: "Reveal in Finder" });
    // An icon: no text, the label as its tooltip.
    expect(button.getAttribute("title")).toBe("Reveal in Finder");
    expect(button.textContent).toBe("");
    expect(button.querySelector("svg")).toBeTruthy();

    fireEvent.click(button);
    await waitFor(() => expect(opener.revealItemInDir).toHaveBeenCalledTimes(1));
    expect(opener.revealItemInDir).toHaveBeenCalledWith(FILE);
    onlyRevealed();
    expect(onClose).not.toHaveBeenCalled();
    expect(side()).toBe(panel);
  });
});

describe("rf2_no_file_no_button", () => {
  it("rf2_no_file_no_button: docked, there is no reveal button until a file is previewed", async () => {
    setPreview(null);
    render(<PreviewPanel onClose={vi.fn()} />);
    const panel = side()!;
    expect(within(panel).queryByRole("button", { name: "Reveal in Finder" })).toBeNull();
    setPreview(FILE);
    expect(within(panel).getByRole("button", { name: "Reveal in Finder" })).toBeTruthy();
  });

  it("rf2_no_file_no_button: popped out, there is no reveal button until a file is previewed", async () => {
    setPreview(null);
    render(<PreviewPanel popOut onClose={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: "Preview" });
    expect(within(dialog).queryByRole("button", { name: "Reveal in Finder" })).toBeNull();
    setPreview(FILE);
    expect(within(screen.getByRole("dialog", { name: "main.rs" })).getByRole("button", { name: "Reveal in Finder" })).toBeTruthy();
  });
});

describe("rf2_label_per_os", () => {
  it("rf2_label_per_os: on Windows both headers read \"Show in Explorer\"", async () => {
    setPlatform("Win32");
    const dialog = await popOut();
    expect(within(dialog).getByRole("button", { name: "Show in Explorer" }).textContent).toBe("Show in Explorer");
    expect(within(dialog).queryByRole("button", { name: "Reveal in Finder" })).toBeNull();
    cleanup();

    const panel = await docked();
    expect(within(panel).getByRole("button", { name: "Show in Explorer" }).getAttribute("title")).toBe("Show in Explorer");
    expect(within(panel).queryByRole("button", { name: "Reveal in Finder" })).toBeNull();
  });
});

describe("rf2_failure_toasts", () => {
  const gone = () => opener.revealItemInDir.mockRejectedValueOnce("No such file or directory (os error 2)");

  it("rf2_failure_toasts: popped out, a failed reveal shows RF1's toast and the dialog stays as it was", async () => {
    gone();
    const dialog = await popOut();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reveal in Finder" }));
    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(toasts[0].title).toBe("Can't reveal in finder");
    expect(toasts[0].body).toContain(FILE);
    onlyRevealed();
    expect(usePreviewPopOut.getState().open).toBe(true);
    expect(screen.getByRole("dialog", { name: "main.rs" })).toBe(dialog);
    expect(dialog.contains(screen.getByTestId("monaco-stub"))).toBe(true);
    expect(active().previewPath).toBe(FILE);
    expect(stub.editors).toHaveLength(1);
  });

  it("rf2_failure_toasts: docked, a failed reveal shows RF1's toast and the panel stays as it was", async () => {
    gone();
    const onClose = vi.fn();
    const panel = await docked(onClose);
    fireEvent.click(within(panel).getByRole("button", { name: "Reveal in Finder" }));
    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(toasts[0].body).toContain(FILE);
    onlyRevealed();
    expect(onClose).not.toHaveBeenCalled();
    expect(side()).toBe(panel);
    expect(panel.contains(screen.getByTestId("monaco-stub"))).toBe(true);
    expect(active().previewPath).toBe(FILE);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(stub.editors).toHaveLength(1);
  });
});
