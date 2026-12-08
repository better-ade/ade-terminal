import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";

/**
 * Story CT20: the pop-out shows each file in its viewer
 * (`_bmad-output/initiative-light-db-source/CT20-the-pop-out-shows-each-file-in-its-viewer.md`).
 * Each describe is one acceptance criterion, named as the story names it.
 *
 * BinaryView is the real one, so its `read_file_base64` is seen; the viewers
 * it loads lazily (pdf.js, mammoth, the video player) are stand-ins that show
 * the bytes they were given. Images use the real ImageView.
 */

type Handler = (args: Record<string, unknown>) => unknown;
type Chan = { onmessage: ((e: unknown) => void) | null };
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  watches: {} as Record<string, Chan>,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (h.handlers[cmd]) return h.handlers[cmd](args);
    throw new Error(`unexpected command: ${cmd}`);
  }),
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
  },
}));
vi.mock("@monaco-editor/react", () => import("../../editor/__tests__/monacoStub"));
vi.mock("../../editor/monacoSetup", () => ({}));
vi.mock("../../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async () => null),
  serializeTerminalBuffer: vi.fn(() => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  detachInstance: vi.fn(),
}));
vi.mock("../../viewer/PdfView", () => ({
  default: ({ data }: { data: string }) => <div data-testid="pdf-view" data-bytes={data} />,
}));
vi.mock("../../viewer/DocxView", () => ({
  default: ({ data }: { data: string }) => <div data-testid="docx-view" data-bytes={data} />,
}));
vi.mock("../../viewer/VideoView", () => ({
  default: ({ path, data }: { path: string; data: string }) => <div data-testid="video-view" data-path={path} data-bytes={data} />,
}));
Element.prototype.scrollIntoView = vi.fn();

import { invoke } from "@tauri-apps/api/core";
import { stub, type FakeEditor } from "../../editor/__tests__/monacoStub";
import CodeTrailTab from "../CodeTrailTab";
import { useTabStore } from "../../../stores/tabStore";
import type { RelatedRepos } from "../../../lib/relatedRepos";
import { repoItem, clickRow, escapeDialog } from "./tree";

beforeAll(async () => {
  await import("../../viewer/CodeView");
  await import("../../changes/ChangesDiff");
  await import("../../viewer/MarkdownView");
});

const ROOT = "/code/api";
const HUB: RelatedRepos = {
  own: { root: "/hub", name: "hub", branch: "main" },
  repos: [{ root: ROOT, name: "api", branch: "dev" }],
  skipped: [],
  overflow: [],
};
const PDF = "docs/spec.pdf";
const DOCX = "docs/brief.docx";
const PNG = "docs/shot.png";
const MP4 = "docs/demo.mp4";
const MD = "README.md";
const HTML = "site/index.html";
const TS = "src/main.ts";
/** Story CT21: a kind with no viewer. */
const PPT = "docs/old.ppt";
/** The text trail_read gives; the binary files have none (it refuses them). */
const TEXT: Record<string, string> = {
  [MD]: "# Hello trail\n\nSome words.\n",
  [HTML]: "<h1>Page</h1><script>alert(1)</script>\n",
  [TS]: "export const a = 1;\n",
};
const BINARY = new Set([PDF, DOCX, PNG, MP4, PPT]);
/** Every file is changed: Side by side shows for each. */
const change = (path: string) => ({ path, oldPath: null, status: "M", added: 1, removed: 0, binary: BINARY.has(path), mtimeMs: 1 });
/** What read_file_base64 answers; a test changes it to see a reload. */
let bytes: string;

beforeEach(() => {
  stub.reset();
  h.watches = {};
  bytes = "AAAA";
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
  h.handlers = {
    trail_open: async () => HUB,
    trail_close: async () => null,
    trail_files_drop: async () => null,
    trail_files: async () => ({ files: [...BINARY, ...Object.keys(TEXT)], capped: false }),
    agent_status_get: async () => ({ project: "/hub", enabled: false, unavailable: null }),
    session_ledger_watch: async () => 1,
    session_ledger_unwatch: async () => null,
    changes_status: async ({ dir }) => dir === ROOT
      ? { root: ROOT, name: "api", branch: "dev", files: [...BINARY, ...Object.keys(TEXT)].map(change) }
      : { root: "/hub", name: "hub", branch: "main", files: [] },
    changes_ignored: async () => [],
    watch_directory: async ({ dir, onEvent }) => {
      h.watches[String(dir)] = onEvent as Chan;
      return Object.keys(h.watches).length;
    },
    unwatch_directory: async () => null,
    trail_read: async ({ path }) => {
      const text = TEXT[String(path)];
      if (text === undefined) throw "Binary file, not shown";
      return { text, marks: { added: [[1, 1]], changed: [], removedAfter: [], deleted: false }, truncated: false };
    },
    changes_diff: async ({ path }) => ({ original: `HEAD ${path}\n`, modified: `work ${path}\n`, binary: false, truncated: false, lines: 1 }),
    read_file_base64: async () => bytes,
    file_size: async () => 1024,
  };
});

function calls(cmd: string) {
  return vi.mocked(invoke).mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, unknown>);
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const rowOf = async (path: string) => {
  const api = await repoItem("api");
  return within(api).findByRole("treeitem", { name: new RegExp(`${escape(path)}$`) });
};
const lastEditor = () => stub.editors[stub.editors.length - 1] as FakeEditor;
const toggle = (dialog: HTMLElement, name: string) => within(dialog).queryByRole("button", { name });

/** Pops out `path` from its row in the changed files; the dialog, once it names the file. */
async function pop(path: string): Promise<HTMLElement> {
  await clickRow(() => rowOf(path));
  const dialog = await screen.findByRole("dialog", {}, { timeout: 3000 });
  expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent).toContain(path);
  return dialog;
}

/** The code view in `dialog`, mounted, with `path`'s text and its marks. */
async function codeIn(dialog: HTMLElement, path: string) {
  const code = await within(dialog).findByTestId("monaco-stub", {}, { timeout: 5000 });
  await waitFor(() => expect(code.dataset.mounted).toBe("true"));
  await waitFor(() => expect(lastEditor().getValue()).toBe(TEXT[path]));
  await waitFor(() => expect(lastEditor().decorationSets.some((set) => set.length > 0)).toBe(true));
  return code;
}

describe("ct20_pdf_pops", () => {
  it("ct20_pdf_pops: a click on a .pdf row shows the dialog with the PDF viewer, its bytes read by read_file_base64 at root/path; trail_read is not called for it", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const dialog = await pop(PDF);
    const view = await within(dialog).findByTestId("pdf-view", {}, { timeout: 3000 });
    expect(view.dataset.bytes).toBe("AAAA");
    expect(calls("read_file_base64")).toContainEqual({ path: `${ROOT}/${PDF}` });
    expect(calls("trail_read").filter((a) => a.path === PDF)).toEqual([]);
    // Not the refusal, and no code view.
    expect(within(dialog).queryByText(/Can't open/)).toBeNull();
    expect(within(dialog).queryByTestId("monaco-stub")).toBeNull();
  });
});

describe("ct20_other_binary", () => {
  it("ct20_other_binary: .docx, .png and .mp4 rows each show their viewer in the dialog", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);

    let dialog = await pop(DOCX);
    expect((await within(dialog).findByTestId("docx-view", {}, { timeout: 3000 })).dataset.bytes).toBe("AAAA");
    await escapeDialog();

    dialog = await pop(PNG);
    const img = await within(dialog).findByRole("img", {}, { timeout: 3000 });
    expect(img.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    await escapeDialog();

    dialog = await pop(MP4);
    const video = await within(dialog).findByTestId("video-view", {}, { timeout: 3000 });
    expect(video.dataset.path).toBe(`${ROOT}/${MP4}`);
    expect(video.dataset.bytes).toBe("AAAA");

    for (const path of [DOCX, PNG, MP4]) {
      expect(calls("read_file_base64")).toContainEqual({ path: `${ROOT}/${path}` });
      expect(calls("trail_read").filter((a) => a.path === path)).toEqual([]);
    }
  });
});

describe("ct20_markdown_rendered", () => {
  it("ct20_markdown_rendered: a .md row shows it rendered (its heading as a heading); Source shows the code view with its marks", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const dialog = await pop(MD);
    const heading = await within(dialog).findByRole("heading", { level: 1 }, { timeout: 3000 });
    expect(heading.textContent).toBe("Hello trail");
    const rendered = toggle(dialog, "Rendered")!;
    const source = toggle(dialog, "Source")!;
    expect(rendered.getAttribute("aria-pressed")).toBe("true");
    expect(source.getAttribute("aria-pressed")).toBe("false");
    expect(within(dialog).queryByTestId("monaco-stub")).toBeNull();

    fireEvent.click(source);
    expect(source.getAttribute("aria-pressed")).toBe("true");
    await codeIn(dialog, MD);
    expect(within(dialog).queryByRole("heading", { level: 1 })).toBeNull();

    // Rendered first for each file: the next pop-out of it starts rendered.
    await escapeDialog();
    const again = await pop(MD);
    expect(await within(again).findByRole("heading", { level: 1 }, { timeout: 3000 })).toBeTruthy();
    expect(toggle(again, "Rendered")!.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("ct20_html_rendered", () => {
  it("ct20_html_rendered: a .html row shows the sandboxed frame (sandbox=\"\", the file's text as srcdoc); Source shows the code view", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const dialog = await pop(HTML);
    const frame = await waitFor(() => {
      const f = dialog.querySelector("iframe");
      expect(f).not.toBeNull();
      return f!;
    });
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).toBe(TEXT[HTML]);
    expect(toggle(dialog, "Rendered")!.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(toggle(dialog, "Source")!);
    await codeIn(dialog, HTML);
    expect(dialog.querySelector("iframe")).toBeNull();
  });
});

describe("ct20_code_unchanged", () => {
  it("ct20_code_unchanged: a .ts row shows the code view with no Rendered | Source", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const dialog = await pop(TS);
    await codeIn(dialog, TS);
    expect(toggle(dialog, "Rendered")).toBeNull();
    expect(toggle(dialog, "Source")).toBeNull();
    expect(toggle(dialog, "Changes only")).not.toBeNull();
    expect(toggle(dialog, "Side by side")).not.toBeNull();
    expect(calls("read_file_base64")).toEqual([]);
  });
});

describe("ct20_tools_follow_code", () => {
  it("ct20_tools_follow_code: over Rendered and over a binary view, Changes only and Side by side are hidden; in Source they show", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    // Over Rendered: hidden, and no diff, though Side by side was left on.
    let dialog = await pop(TS);
    await codeIn(dialog, TS);
    fireEvent.click(toggle(dialog, "Side by side")!);
    await within(dialog).findByTestId("monaco-diff-stub", {}, { timeout: 5000 });
    await escapeDialog();

    dialog = await pop(MD);
    await within(dialog).findByRole("heading", { level: 1 }, { timeout: 3000 });
    expect(toggle(dialog, "Changes only")).toBeNull();
    expect(toggle(dialog, "Side by side")).toBeNull();
    expect(within(dialog).queryByTestId("monaco-diff-stub")).toBeNull();

    // In Source: both show; Side by side is still on, so the diff shows.
    fireEvent.click(toggle(dialog, "Source")!);
    await waitFor(() => expect(toggle(dialog, "Side by side")).not.toBeNull());
    expect(toggle(dialog, "Side by side")!.getAttribute("aria-pressed")).toBe("true");
    await within(dialog).findByTestId("monaco-diff-stub", {}, { timeout: 5000 });
    fireEvent.click(toggle(dialog, "Side by side")!);
    await waitFor(() => expect(toggle(dialog, "Changes only")).not.toBeNull());
    await codeIn(dialog, MD);
    await escapeDialog();

    // Over a binary view: hidden, though the file is changed.
    dialog = await pop(PDF);
    await within(dialog).findByTestId("pdf-view", {}, { timeout: 3000 });
    expect(toggle(dialog, "Changes only")).toBeNull();
    expect(toggle(dialog, "File")).toBeNull();
    expect(toggle(dialog, "Side by side")).toBeNull();
    expect(toggle(dialog, "Rendered")).toBeNull();
    // Open in a tab stays for every kind.
    expect(toggle(dialog, "Open in a tab")).not.toBeNull();
  });
});

describe("ct20_binary_reloads", () => {
  it("ct20_binary_reloads: a status refresh of the PDF's repository reads its bytes again", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const dialog = await pop(PDF);
    await waitFor(() => expect(within(dialog).getByTestId("pdf-view").dataset.bytes).toBe("AAAA"), { timeout: 3000 });
    await waitFor(() => expect(h.watches[ROOT]).toBeTruthy());
    const asked = calls("read_file_base64").length;

    bytes = "BBBB";
    act(() => { h.watches[ROOT].onmessage?.({ type: "changed", path: `${ROOT}/${PDF}` }); });
    await waitFor(() => expect(calls("read_file_base64").length).toBeGreaterThan(asked), { timeout: 3000 });
    for (const args of calls("read_file_base64").slice(asked)) expect(args).toEqual({ path: `${ROOT}/${PDF}` });
    await waitFor(() => expect(within(dialog).getByTestId("pdf-view").dataset.bytes).toBe("BBBB"), { timeout: 3000 });
    expect(calls("trail_read").filter((a) => a.path === PDF)).toEqual([]);
  });
});

describe("ct21_no_preview", () => {
  it("ct21_no_preview: in the Code trail pop-out, a .ppt row shows \"No preview for .ppt files\" and the dialog stays open", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const dialog = await pop(PPT);
    const note = await within(dialog).findByText("No preview for .ppt files", {}, { timeout: 3000 });
    expect(note.closest('[role="status"]')).not.toBeNull();
    // Nothing is read for it: trail_read refuses binary files, and no viewer takes its bytes.
    expect(calls("trail_read").filter((a) => a.path === PPT)).toEqual([]);
    expect(calls("read_file_base64")).toEqual([]);
    expect(within(dialog).queryByText(/Can't open/)).toBeNull();
    // The code's tools don't show over it, though the file is changed; Open in a tab does.
    expect(toggle(dialog, "Side by side")).toBeNull();
    expect(toggle(dialog, "Changes only")).toBeNull();
    expect(toggle(dialog, "Open in a tab")).not.toBeNull();

    // A status refresh of its repository leaves the dialog open on the note.
    await waitFor(() => expect(h.watches[ROOT]).toBeTruthy());
    const statuses = calls("changes_status").length;
    act(() => { h.watches[ROOT].onmessage?.({ type: "changed", path: `${ROOT}/${PPT}` }); });
    await waitFor(() => expect(calls("changes_status").length).toBeGreaterThan(statuses), { timeout: 3000 });
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(within(dialog).getByText("No preview for .ppt files")).toBeTruthy();
    expect(calls("trail_read").filter((a) => a.path === PPT)).toEqual([]);
  });
});
