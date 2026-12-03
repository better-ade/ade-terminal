/**
 * Story CV2: a TypeScript project over the repository's files, in Monaco's
 * own bundled TypeScript worker. Imported only with `import()` from the Trace
 * pane, so Monaco and the worker stay out of the startup graph.
 *
 * The worker is the app's existing `ts.worker` (through MonacoEnvironment, set
 * by monacoSetup), started the way Monaco starts its own language worker. It
 * gets no editor models: the files are its extra libs, read by Rust's
 * `trace_sources` (git-ignored and generated folders left out).
 *
 * Story CT3 (`.ade/context/trace.md`, "Worker ownership"): one project per
 * root, reference-counted by its users (the Code trail's links, a Trace pane).
 * Each user acquires a handle and releases it when it closes; a new user
 * refreshes the files the project holds. Unreferenced projects stay in an LRU
 * of TS_PROJECTS_MAX; only those are ever disposed.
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

/** Unreferenced projects kept for reuse; the least recently used beyond this are disposed. */
export const TS_PROJECTS_MAX = 2;

interface Entry {
  refs: number;
  worker: monaco.editor.MonacoWebWorker<TraceWorker> | null;
  used: number;
}
const pool = new Map<string, Entry>();
let clock = 0;

/** A user's hold on a root's project: `release` drops it, once. */
export interface TsProjectHandle {
  project: Promise<TsProject>;
  release(): void;
}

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

function dispose(root: string, e: Entry): void {
  e.worker?.dispose();
  pool.delete(root);
}

/** Disposes unreferenced projects: any without a worker, then the oldest past TS_PROJECTS_MAX. */
function evict(): void {
  for (const [root, e] of pool) if (e.refs === 0 && !e.worker) pool.delete(root);
  const idle = [...pool].filter(([, e]) => e.refs === 0).sort((a, b) => a[1].used - b[1].used);
  for (const [root, e] of idle.slice(0, Math.max(0, idle.length - TS_PROJECTS_MAX))) dispose(root, e);
}

/**
 * Holds `root`'s project and loads (or refreshes) it. A handle released
 * before its load finishes starts no worker; its `project` rejects.
 */
export function acquireTsProject(root: string): TsProjectHandle {
  let e = pool.get(root);
  if (!e) {
    e = { refs: 0, worker: null, used: 0 };
    pool.set(root, e);
  }
  const entry = e;
  entry.refs++;
  entry.used = ++clock;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    entry.refs--;
    entry.used = ++clock;
    evict();
  };
  const project = (async (): Promise<TsProject> => {
    const sources = await invoke<Sources>("trace_sources", { root });
    // The user closed while the files were read: start nothing.
    if (released) throw new Error("The trace was closed");
    const files: Record<string, string> = {};
    const extraLibs: ExtraLibs = {};
    for (const f of sources.files) {
      files[f.path] = f.text;
      extraLibs[fileUri(root, f.path)] = { content: f.text, version: version(f.text) };
    }
    let service: TraceWorker;
    if (entry.worker) {
      service = await entry.worker.getProxy();
      await service.updateExtraLibs(extraLibs);
    } else {
      entry.worker = start(extraLibs);
      service = await entry.worker.getProxy();
    }
    return { service, files, truncated: sources.truncated, dispose: release };
  })();
  return { project, release };
}

/** Ends every project, held or not (tests, and a full teardown). */
export function disposeAllTsProjects(): void {
  for (const [root, e] of [...pool]) dispose(root, e);
}
