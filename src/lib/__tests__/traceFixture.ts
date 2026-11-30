/**
 * Story CV2's fixture repository, and a TypeScript project over it built with
 * Monaco's own bundled TypeScript worker class (`tsWorker.js`, the code the
 * app's `ts.worker` runs). Only the web-worker transport is left out: the
 * tests call the same TypeScriptWorker in-process.
 */
import { TypeScriptWorker } from "monaco-editor/esm/vs/language/typescript/tsWorker.js";
import { fileUri, TRACE_COMPILER_OPTIONS, type TsProject, type TsService } from "../trace";

export const ROOT = "/repo";

export const FIXTURE: Record<string, string> = {
  "src/lib/viewerKind.ts": [
    'export type ViewerKind = "pdf" | "text";',
    "export const defaults = { strict: false, limit: 3 };",
    "export function viewerKind(path: string): ViewerKind {",
    '  return isPdf(path) ? "pdf" : plain(path);',
    "}",
    "function isPdf(path: string): boolean {",
    '  return path.endsWith(".pdf");',
    "}",
    "function plain(_path: string): ViewerKind {",
    '  return "text";',
    "}",
    "export class Registry {",
    "  kinds: ViewerKind[] = [];",
    "  add(path: string) {",
    "    this.kinds.push(plain(path));",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/components/BinaryView.tsx": [
    'import { viewerKind, defaults } from "../lib/viewerKind";',
    "export function BinaryView({ path }: { path: string }) {",
    "  const kind = viewerKind(path);",
    "  return <div>{kind}{defaults.limit}</div>;",
    "}",
    "",
  ].join("\n"),
  "src/lib/openFile.js": [
    'import { viewerKind } from "./viewerKind";',
    "export function openFile(p) {",
    '  if (viewerKind(p) === "pdf") return 1;',
    "  return 0;",
    "}",
    "",
  ].join("\n"),
  "src/components/EditorTab.tsx": [
    'import { BinaryView } from "./BinaryView";',
    "export function EditorTab({ path }: { path: string }) {",
    "  return <BinaryView path={path} />;",
    "}",
    "",
  ].join("\n"),
  "src/App.tsx": [
    'import { EditorTab } from "./components/EditorTab";',
    'import { Registry } from "./lib/viewerKind";',
    "const registry = new Registry();",
    "export function App() {",
    '  registry.add("x");',
    '  return <EditorTab path="a" />;',
    "}",
    "",
  ].join("\n"),
};

/** A project over `files`, in Monaco's TypeScript worker class. */
export function tsProject(files: Record<string, string>, root = ROOT): TsProject {
  const extraLibs: Record<string, { content: string; version: number }> = {};
  for (const [rel, content] of Object.entries(files)) extraLibs[fileUri(root, rel)] = { content, version: 1 };
  const worker = new TypeScriptWorker(
    { getMirrorModels: () => [] },
    { compilerOptions: TRACE_COMPILER_OPTIONS, extraLibs, inlayHintsOptions: {} },
  );
  return { service: worker as unknown as TsService, files, truncated: false, dispose: () => {} };
}

/** The 1-based line and column of the `nth` (0-based) `needle` in `rel`. */
export function at(rel: string, needle: string, nth = 0): { line: number; column: number } {
  const text = FIXTURE[rel];
  let i = -1;
  for (let n = 0; n <= nth; n++) i = text.indexOf(needle, i + 1);
  if (i < 0) throw new Error(`${needle} not in ${rel}`);
  const before = text.slice(0, i).split("\n");
  return { line: before.length, column: before[before.length - 1].length + 1 };
}
