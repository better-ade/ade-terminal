import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@monaco-editor/react", () => import("../editor/__tests__/monacoStub"));
vi.mock("../editor/monacoSetup", () => ({}));
vi.mock("../editor/MermaidPreview", () => ({ default: () => null }));
vi.mock("../editor/DiagramChat", () => ({ default: () => null }));

import { invoke } from "@tauri-apps/api/core";
import { convert } from "ade-diagram";
import EditorTab from "../EditorTab";
import { findMountedEditor, stub } from "../editor/__tests__/monacoStub";
import { useTabStore } from "../../stores/tabStore";

const FLOW = 'flowchart LR\n  a(["Start"]) --> b["Submit form"] --> c(["End"])\n';
const addEditorTab = vi.fn(() => "new-tab");
const realAdd = useTabStore.getState().addEditorTab;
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
