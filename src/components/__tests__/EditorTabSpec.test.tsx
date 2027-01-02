import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@monaco-editor/react", () => import("../editor/__tests__/monacoStub"));
vi.mock("../editor/monacoSetup", () => ({}));
vi.mock("../../hooks/useTerminal", () => ({ destroyInstance: vi.fn(), detachInstance: vi.fn() }));
vi.mock("../editor/MermaidPreview", () => ({ default: () => null }));
vi.mock("../editor/DiagramChat", () => ({ default: () => null }));

import { invoke } from "@tauri-apps/api/core";
import { convert } from "ade-diagram";
import EditorTab from "../EditorTab";
import { findMountedEditor, stub } from "../editor/__tests__/monacoStub";
import { useTabStore } from "../../stores/tabStore";
import { dropDraft, getDraft } from "../../lib/editorDrafts";
import { editorDirty } from "../../lib/editorDirty";
import { markdownToHtml } from "../../lib/markdown";

const FLOW = 'flowchart LR\n  a(["Start"]) --> b["Submit form"] --> c(["End"])\n';
const addEditorTab = vi.fn(() => "new-tab");
const { addEditorTab: realAdd, tabs: realTabs } = useTabStore.getState();
let taken: Set<string>;
let writes: { path: string; content: string }[];
let failWrite: string | null;

beforeEach(() => {
  taken = new Set();
  writes = [];
  failWrite = null;
  addEditorTab.mockClear();
  useTabStore.setState({ addEditorTab });
});
afterEach(() => {
  cleanup();
  dropDraft("t1");
  // Not with closeTab: two at once race on its lazy import, and the second gets the real module, not the mock.
  useTabStore.getState().tabs.forEach((t) => dropDraft(t.id));
  useTabStore.setState({ tabs: realTabs, activeTabId: realTabs[0].id });
  useTabStore.setState({ addEditorTab: realAdd });
});

async function open(path: string, text: string) {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    const a = args as { path: string; content: string };
    if (cmd === "read_file") return text;
    if (cmd !== "write_new_text_file") throw new Error(`unexpected ${cmd}`);
    if (failWrite) throw failWrite;
    if (taken.has(a.path)) return false;
    writes.push(a);
    return true;
  });
  render(<EditorTab tabId="t1" filePath={path} />);
  await findMountedEditor();
}
const type = (text: string) => act(() => (stub.renders[stub.renders.length - 1].onChange as (v: string) => void)(text));
const press = () => fireEvent.click(screen.getByRole("button", { name: "Spec this diagram" }));

it("sd1_writes_beside_and_opens: the prompt goes next to the diagram and opens", async () => {
  await open("/r/docs/leave.mmd", FLOW);
  press();
  await waitFor(() => expect(addEditorTab).toHaveBeenCalledWith("/r/docs/leave.spec-prompt.md"));
  expect(writes).toEqual([{ path: "/r/docs/leave.spec-prompt.md", content: convert(FLOW).prompt }]);
  expect(writes[0].content).toContain('"Submit form"');
});

it("sd1_never_replaces: a taken name goes to -2, then -3", async () => {
  await open("/r/leave.mermaid", FLOW);
  taken = new Set(["/r/leave.spec-prompt.md", "/r/leave.spec-prompt-2.md"]);
  press();
  await waitFor(() => expect(addEditorTab).toHaveBeenCalledWith("/r/leave.spec-prompt-3.md"));
  expect(writes.map((w) => w.path)).toEqual(["/r/leave.spec-prompt-3.md"]);
});

it("sd1_unsaved_edits: the text in the editor is converted, and the diagram is not saved", async () => {
  await open("/r/leave.mmd", FLOW);
  type(FLOW.replace("Submit form", "Ask for leave"));
  press();
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].content).toContain('"Ask for leave"');
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toEqual(["read_file", "write_new_text_file"]);
});

it("sd1_bad_diagram: the message and line show, nothing is written, and an edit clears it", async () => {
  await open("/r/seq.mmd", "sequenceDiagram\n  A->>B: hi\n");
  press();
  expect((await screen.findByRole("alert")).textContent).toBe("Line 1: Only Mermaid flowcharts (flowchart or graph) are supported.");
  expect(writes).toEqual([]);
  expect(addEditorTab).not.toHaveBeenCalled();
  type(FLOW);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it.each(["![x](https://e.test/p.png)", "[x](https://e.test/p)", "[x](e.test/p)"])(
  "sd1_label_is_no_link: the label %s is no image, and no link that hides its address, in the rendered draft",
  async (label) => {
    await open("/r/leave.mmd", FLOW.replace("Submit form", label));
    press();
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].content).toContain("e.test/p");
    const draft = new DOMParser().parseFromString(markdownToHtml(writes[0].content), "text/html");
    expect(draft.querySelectorAll("img")).toHaveLength(0);
    // Markdown links a bare address by itself; that one shows where it goes.
    for (const a of draft.querySelectorAll("a")) expect(a.textContent).toBe(a.getAttribute("href"));
  },
);
it("sd1_empty_diagram: an empty file keeps its editor and says why", async () => {
  await open("/r/new.mmd", "");
  press();
  expect((await screen.findByRole("alert")).textContent).not.toBe("");
  expect(screen.getByTestId("monaco-stub")).toBeTruthy();
  expect(writes).toEqual([]);
});

it("sd1_write_fails: the reason shows and no tab opens", async () => {
  await open("/r/leave.mmd", FLOW);
  failWrite = "Failed to write file: Permission denied";
  press();
  expect((await screen.findByRole("alert")).textContent).toContain("Permission denied");
  expect(addEditorTab).not.toHaveBeenCalled();
});

it("sd1_only_diagrams: other files have no button", async () => {
  await open("/r/notes.txt", "hello");
  expect(screen.queryByRole("button", { name: "Spec this diagram" })).toBeNull();
});

it("sd1_late_error: an error about text that has since changed never shows", async () => {
  await open("/r/leave.mmd", FLOW);
  let fail!: (reason: string) => void;
  vi.mocked(invoke).mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
  press();
  await waitFor(() => expect(fail).toBeTruthy());
  type(FLOW.replace("Submit form", "Ask for leave"));
  await act(async () => fail("Permission denied"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect((screen.getByRole("button", { name: "Spec this diagram" }) as HTMLButtonElement).disabled).toBe(false);
});

it("sd1_name_limit: after 100 taken names it says so and writes nothing", async () => {
  await open("/r/leave.mmd", FLOW);
  taken = { has: () => true } as unknown as Set<string>;
  press();
  expect((await screen.findByRole("alert")).textContent).toContain("100 spec prompts");
  expect(writes).toEqual([]);
});

/** Like App: the store's active tab is the only one mounted. */
function ActiveTab() {
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  return tab?.editorFilePath ? <EditorTab tabId={tab.id} filePath={tab.editorFilePath} /> : null;
}
const EDITED = FLOW.replace("Submit form", "Ask for leave");
const shown = () => stub.renders[stub.renders.length - 1].value;
const diskCalls = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "write_text_file");

async function openInApp() {
  useTabStore.setState({ addEditorTab: realAdd });
  const files: Record<string, string> = { "/r/app.mmd": FLOW };
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    const a = args as { path: string; content: string };
    if (cmd === "read_file") {
      if (a.path in files) return files[a.path];
      throw "No such file";
    }
    if (cmd === "write_new_text_file" || cmd === "write_text_file") files[a.path] = a.content;
    return true;
  });
  const id = useTabStore.getState().addEditorTab("/r/app.mmd");
  render(<ActiveTab />);
  await findMountedEditor();
  return { id, files };
}
const go = (id: string) => act(() => useTabStore.getState().setActiveTab(id));

it("sd1_edits_survive: the prompt opens as source, and the diagram's unsaved edits are there on return", async () => {
  const { id, files } = await openInApp();
  type(EDITED);
  press();
  await waitFor(() => expect(useTabStore.getState().activeTabId).not.toBe(id));
  // As source, in the editor: not rendered.
  await waitFor(() => expect(shown()).toBe(files["/r/app.spec-prompt.md"]));
  expect(files["/r/app.spec-prompt.md"]).toContain('"Ask for leave"');
  // In the background it still counts as unsaved, so closing it asks first.
  expect(await editorDirty(id)).toBe(true);
  go(id);
  await waitFor(() => expect(shown()).toBe(EDITED));
  expect(files["/r/app.mmd"]).toBe(FLOW);
  expect(diskCalls()).toEqual([]);
});

it("sd1_edits_outlive_the_file: a diagram deleted meanwhile still shows its unsaved edits", async () => {
  const { id, files } = await openInApp();
  type(EDITED);
  press();
  await waitFor(() => expect(useTabStore.getState().activeTabId).not.toBe(id));
  delete files["/r/app.mmd"];
  go(id);
  await waitFor(() => expect(shown()).toBe(EDITED));
  expect(screen.getByRole("alert").textContent).toContain("No such file");
});

it("sd1_draft_dropped: undoing the edits, or closing the tab, leaves no draft", async () => {
  const { id } = await openInApp();
  type(EDITED);
  expect(getDraft(id)).toEqual({ text: EDITED, base: FLOW });
  type(FLOW);
  expect(getDraft(id)).toBeUndefined();
  expect(await editorDirty(id)).toBe(false);
  type(EDITED);
  act(() => useTabStore.getState().closeTab(id));
  expect(getDraft(id)).toBeUndefined();
});

/** What Cmd+S runs in the editor now showing. It doesn't wait for the write. */
const saveKey = () => act(async () => {
  const actions = stub.editors[stub.editors.length - 1].actions as { label: string; run: () => unknown }[];
  void actions.find((a) => a.label === "Save File")!.run();
});
const button = (name: string) => screen.queryByRole("button", { name });

/** Edit the diagram, go to the prompt, have someone else change the diagram, and come back. */
async function changedBehind() {
  const app = await openInApp();
  type(EDITED);
  press();
  await waitFor(() => expect(useTabStore.getState().activeTabId).not.toBe(app.id));
  app.files["/r/app.mmd"] = "flowchart LR\n  theirs --> text\n";
  go(app.id);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("changed on disk"));
  expect(shown()).toBe(EDITED);
  return app;
}

it("sd1_changed_on_disk: saving waits for a choice, and Keep mine then saves", async () => {
  const { id, files } = await changedBehind();
  const theirs = files["/r/app.mmd"];
  await saveKey();
  expect(files["/r/app.mmd"]).toBe(theirs);
  // Still unresolved after another trip away.
  go(useTabStore.getState().tabs.find((t) => t.id !== id)!.id);
  go(id);
  await waitFor(() => expect(button("Keep mine")).toBeTruthy());
  fireEvent.click(button("Keep mine")!);
  expect(screen.queryByRole("alert")).toBeNull();
  await saveKey();
  expect(files["/r/app.mmd"]).toBe(EDITED);
  expect(getDraft(id)).toBeUndefined();
});

it("sd1_use_disk: taking the disk version drops the edits and writes nothing", async () => {
  const { id, files } = await changedBehind();
  const theirs = files["/r/app.mmd"];
  fireEvent.click(button("Use the disk version")!);
  await waitFor(() => expect(shown()).toBe(theirs));
  expect(getDraft(id)).toBeUndefined();
  expect(diskCalls()).toEqual([]);
});

const LATER = EDITED.replace("End", "Finish");
it.each([
  ["comes back saved", EDITED],
  ["keeps later edits, with no false warning", LATER],
])("sd1_save_in_flight: leaving during a save %s", async (_, after) => {
  const { id, files } = await openInApp();
  const answer = vi.mocked(invoke).getMockImplementation()!;
  let finish!: () => void;
  vi.mocked(invoke).mockImplementation((cmd: string, args?: unknown) =>
    cmd === "write_text_file"
      ? new Promise((done) => { finish = () => { files["/r/app.mmd"] = (args as { content: string }).content; done(true); }; })
      : answer(cmd, args as never));
  type(EDITED);
  await saveKey();
  if (after !== EDITED) type(after);
  act(() => void useTabStore.getState().addEditorTab("/r/other.txt"));
  go(id);
  // The close warning holds while the tab waits for the save.
  expect(await editorDirty(id)).toBe(true);
  await act(async () => finish());
  await waitFor(() => expect(shown()).toBe(after));
  await waitFor(async () => expect(await editorDirty(id)).toBe(after !== EDITED));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("sd1_dot_stays: the unsaved dot never goes out while the tab comes back", async () => {
  const { id } = await openInApp();
  type(EDITED);
  press();
  await waitFor(() => expect(useTabStore.getState().activeTabId).not.toBe(id));
  const dots: boolean[] = [];
  const onDot = (e: Event) => {
    const d = (e as CustomEvent).detail;
    if (d.tabId === id) dots.push(d.isDirty);
  };
  window.addEventListener("editor-dirty-change", onDot);
  go(id);
  await waitFor(() => expect(shown()).toBe(EDITED));
  window.removeEventListener("editor-dirty-change", onDot);
  expect(dots.length).toBeGreaterThan(0);
  expect(dots).not.toContain(false);
});

it("sd1_saved_in_background: a save that finishes after the tab is left puts its unsaved dot out", async () => {
  const { id } = await openInApp();
  const answer = vi.mocked(invoke).getMockImplementation()!;
  let finish!: () => void;
  vi.mocked(invoke).mockImplementation((cmd: string, args?: unknown) =>
    cmd === "write_text_file" ? new Promise((done) => { finish = () => done(true); }) : answer(cmd, args as never));
  type(EDITED);
  await saveKey();
  act(() => void useTabStore.getState().addEditorTab("/r/other.txt"));
  expect(await editorDirty(id)).toBe(true);
  const dots: unknown[] = [];
  const onDot = (e: Event) => dots.push((e as CustomEvent).detail);
  window.addEventListener("editor-dirty-change", onDot);
  await act(async () => finish());
  window.removeEventListener("editor-dirty-change", onDot);
  expect(dots).toContainEqual({ tabId: id, isDirty: false });
  expect(await editorDirty(id)).toBe(false);
});

const LATEST = EDITED.replace("End", "Finish");
it.each([
  ["typed back to the text of an earlier save", [EDITED, LATEST], EDITED],
  ["undone to the text before the save", [EDITED], FLOW],
])("sd1_overlapping_saves: text %s is kept and marked unsaved", async (_, saved, after) => {
  const { id, files } = await openInApp();
  const answer = vi.mocked(invoke).getMockImplementation()!;
  const pending: (() => void)[] = [];
  vi.mocked(invoke).mockImplementation((cmd: string, args?: unknown) =>
    cmd === "write_text_file"
      ? new Promise((done) => pending.push(() => { files["/r/app.mmd"] = (args as { content: string }).content; done(true); }))
      : answer(cmd, args as never));
  for (const text of saved) {
    type(text);
    await saveKey();
  }
  type(after);
  act(() => void useTabStore.getState().addEditorTab("/r/other.txt"));
  const dots: unknown[] = [];
  const onDot = (e: Event) => dots.push((e as CustomEvent).detail);
  window.addEventListener("editor-dirty-change", onDot);
  for (let i = 0; i < saved.length; i++) {
    expect(pending).toHaveLength(i + 1); // one write at a time, so the last save is the one on disk
    await act(async () => pending[i]());
  }
  window.removeEventListener("editor-dirty-change", onDot);
  expect(files["/r/app.mmd"]).toBe(saved[saved.length - 1]);
  expect(dots[dots.length - 1]).toEqual({ tabId: id, isDirty: true });
  expect(await editorDirty(id)).toBe(true);
  go(id);
  await waitFor(() => expect(shown()).toBe(after));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("sd1_undone_save_fails: text undone during a save that fails leaves no false warning", async () => {
  const { id } = await openInApp();
  const answer = vi.mocked(invoke).getMockImplementation()!;
  let fail!: () => void;
  vi.mocked(invoke).mockImplementation((cmd: string, args?: unknown) =>
    cmd === "write_text_file" ? new Promise((_, no) => { fail = () => no("disk full"); }) : answer(cmd, args as never));
  type(EDITED);
  await saveKey();
  type(FLOW);
  act(() => void useTabStore.getState().addEditorTab("/r/other.txt"));
  await act(async () => fail());
  expect(await editorDirty(id)).toBe(false);
});

it("sd1_save_after_failure: a save waiting behind one that fails is still written", async () => {
  const { id, files } = await openInApp();
  const answer = vi.mocked(invoke).getMockImplementation()!;
  let fail: (() => void) | undefined;
  vi.mocked(invoke).mockImplementation((cmd: string, args?: unknown) =>
    cmd === "write_text_file" && !fail ? new Promise((_, no) => { fail = () => no("disk full"); }) : answer(cmd, args as never));
  type(EDITED);
  await saveKey();
  type(LATEST);
  await saveKey();
  await act(async () => fail!());
  await waitFor(() => expect(files["/r/app.mmd"]).toBe(LATEST));
  await waitFor(async () => expect(await editorDirty(id)).toBe(false));
});
