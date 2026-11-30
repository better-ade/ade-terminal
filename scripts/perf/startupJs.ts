import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Story LW1: the JavaScript the window loads before the first terminal is
 * usable, from a `vite build` made with ADE_PERF=1 (vite.config.ts), which
 * writes `.vite/manifest.json` and `.vite/modules.json` (each chunk's modules).
 *
 * Startup JS = the entry chunk, the boot chunks the entry loads at once
 * (`bootChunks`, matched by chunk name, e.g. "App": main.tsx imports it right
 * after hydrating), and every chunk those import statically. Dynamic imports
 * (the lazy panels) are not counted. Bytes are the minified files on disk.
 */

export interface Budget {
  startupJsBytes: { measured: number; budget: number };
  installerBytes: { measured: number; budget: number };
  coldStartMs: { measured: number; budget: number };
  idleMemoryMB: { measured: number; budget: number };
  bootChunks: string[];
  mustBeLazy: string[];
}

interface ManifestChunk {
  file: string;
  name?: string;
  src?: string;
  isEntry?: boolean;
  imports?: string[];
  dynamicImports?: string[];
}
type Manifest = Record<string, ManifestChunk>;

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

/** The manifest keys of the startup graph, plus the boot chunk names not found. */
function eagerKeys(manifest: Manifest, bootChunks: string[]): { keys: string[]; missing: string[] } {
  const roots = Object.keys(manifest).filter((k) => manifest[k].isEntry);
  const missing: string[] = [];
  for (const name of bootChunks) {
    const key = Object.keys(manifest).find((k) => manifest[k].name === name || manifest[k].src === name);
    if (key) roots.push(key);
    else missing.push(name);
  }
  const seen = new Set<string>();
  const walk = (key: string) => {
    if (seen.has(key) || !manifest[key]) return;
    seen.add(key);
    for (const i of manifest[key].imports ?? []) walk(i);
  };
  roots.forEach(walk);
  return { keys: [...seen], missing };
}

/** The JS files (relative to `dist`) loaded before the first terminal. */
export function eagerFiles(dist: string, bootChunks: string[]): string[] {
  const manifest = readJson<Manifest>(join(dist, ".vite/manifest.json"));
  return eagerKeys(manifest, bootChunks).keys.map((k) => manifest[k].file).filter((f) => f.endsWith(".js"));
}

export interface StartupResult {
  ok: boolean;
  bytes: number;
  budget: number;
  files: { file: string; bytes: number }[];
  problems: string[];
}

/**
 * A `mustBeLazy` entry against one module id: a package name matches its
 * folder under node_modules; an app path (starting `src/`, e.g. a lazy panel's
 * folder `src/components/artifact/` or file `src/lib/artifactViewer.ts`)
 * matches that path in the repository.
 */
export function lazyEntryMatches(entry: string, id: string): boolean {
  if (entry.startsWith("src/")) {
    const path = id.split("?")[0].replace(/\\/g, "/");
    return entry.endsWith("/") ? path.includes(`/${entry}`) : path.endsWith(`/${entry}`);
  }
  return id.includes(`/node_modules/${entry}/`);
}

/** Startup JS against the budget, and the libraries that must stay lazy. */
export function checkStartup(dist: string, budget: Budget): StartupResult {
  const manifest = readJson<Manifest>(join(dist, ".vite/manifest.json"));
  const modules = readJson<Record<string, string[]>>(join(dist, ".vite/modules.json"));
  const { keys, missing } = eagerKeys(manifest, budget.bootChunks);
  const problems = missing.map((name) => `boot chunk "${name}" is not in the manifest (renamed? update docs/perf-budget.json bootChunks)`);
  const files = keys
    .map((k) => manifest[k].file)
    .filter((f) => f.endsWith(".js"))
    .map((file) => ({ file, bytes: statSync(join(dist, file)).size }));
  const bytes = files.reduce((sum, f) => sum + f.bytes, 0);
  const limit = budget.startupJsBytes.budget;
  if (bytes > limit) problems.push(`startup JS is over budget: ${bytes} bytes, budget ${limit} bytes`);
  for (const { file } of files) {
    for (const lib of budget.mustBeLazy) {
      if ((modules[file] ?? []).some((id) => lazyEntryMatches(lib, id))) {
        problems.push(`${lib} is in the startup graph (${file}); load it lazily`);
      }
    }
  }
  return { ok: problems.length === 0, bytes, budget: limit, files, problems };
}
