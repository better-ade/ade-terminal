/**
 * Story CV2: a TypeScript project over the repository's files, in Monaco's
 * own bundled TypeScript worker. Imported only with `import()` from the Trace
 * pane, so Monaco and the worker stay out of the startup graph.
 *
 * The worker is the app's existing `ts.worker` (through MonacoEnvironment, set
 * by monacoSetup), started the way Monaco starts its own language worker. It
 * gets no editor models: the files are its extra libs, read by Rust's
 * `trace_sources` (git-ignored and generated folders left out). One worker
 * serves every trace; a new trace refreshes the files it holds, and closing
 * the pane ends it.
 */
import { invoke } from "@tauri-apps/api/core";
import * as monaco from "monaco-editor";
import "../components/editor/monacoSetup";
import { fileUri, TRACE_COMPILER_OPTIONS, type TsProject, type TsService } from "./trace";

interface Sources {
  files: { path: string; text: string }[];
  truncated: boolean;
}
type ExtraLibs = Record<string, { content: string; version: number }>;
interface TraceWorker extends TsService {
  updateExtraLibs(libs: ExtraLibs): Promise<void>;
}

let worker: monaco.editor.MonacoWebWorker<TraceWorker> | null = null;
/** Bumped by every dispose: a load begun before one starts no worker after it. */
let generation = 0;

/** A 32-bit FNV-1a hash: the version TypeScript sees, so unchanged files stay cached. */
function version(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

function start(extraLibs: ExtraLibs): monaco.editor.MonacoWebWorker<TraceWorker> {
  const env = self.MonacoEnvironment;
  if (!env?.getWorker) throw new Error("Monaco's workers are not set up");
  const w = Promise.resolve(env.getWorker("workerMain.js", "typescript")).then((w) => {
    // The handshake Monaco's own createWebWorker does (vs/common/workers.js).
    w.postMessage("ignore");
    w.postMessage({ compilerOptions: TRACE_COMPILER_OPTIONS, extraLibs, inlayHintsOptions: {} });
    return w;
  });
  return monaco.editor.createWebWorker<TraceWorker>({ worker: w });
}

/** Loads (or refreshes) the project for `root`. */
export async function loadTsProject(root: string): Promise<TsProject> {
  const begun = generation;
  const sources = await invoke<Sources>("trace_sources", { root });
  // The pane closed while the files were read: start nothing.
  if (begun !== generation) throw new Error("The trace was closed");
  const files: Record<string, string> = {};
  const extraLibs: ExtraLibs = {};
  for (const f of sources.files) {
    files[f.path] = f.text;
    extraLibs[fileUri(root, f.path)] = { content: f.text, version: version(f.text) };
  }
  let service: TraceWorker;
  if (worker) {
    service = await worker.getProxy();
    await service.updateExtraLibs(extraLibs);
  } else {
    worker = start(extraLibs);
    service = await worker.getProxy();
  }
  return { service, files, truncated: sources.truncated, dispose: disposeTsProject };
}

/** Ends the worker; the next trace starts a fresh one. */
export function disposeTsProject(): void {
  generation++;
  worker?.dispose();
  worker = null;
}
