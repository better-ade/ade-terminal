import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { checkStartup, eagerFiles, lazyEntryMatches, type Budget } from "./perf/startupJs";

/**
 * Story LW1, the speed pass: the budget file, the startup-JS gate over the Vite
 * manifest, the heavy libraries kept lazy, and the release profile.
 */
const ROOT = resolve(__dirname, "..");
const budget: Budget = JSON.parse(readFileSync(resolve(ROOT, "docs/perf-budget.json"), "utf8"));

/** One chunk of a fixture build: its size and the modules rollup put in it. */
interface Chunk { name?: string; entry?: boolean; bytes: number; imports?: string[]; dynamic?: string[]; modules?: string[] }

/** A fake `vite build` output: assets of the given sizes, the manifest, and the module list. */
function fixtureDist(chunks: Record<string, Chunk>): string {
  const dist = mkdtempSync(join(tmpdir(), "lw-perf-"));
  mkdirSync(join(dist, "assets"));
  mkdirSync(join(dist, ".vite"));
  const manifest: Record<string, unknown> = {};
  const modules: Record<string, string[]> = {};
  for (const [key, c] of Object.entries(chunks)) {
    const file = `assets/${key.replace(/^_|\.\w+$/g, "")}.js`;
    writeFileSync(join(dist, file), "x".repeat(c.bytes));
    manifest[key] = { file, name: c.name, isEntry: c.entry, imports: c.imports, dynamicImports: c.dynamic };
    modules[file] = c.modules ?? [`/repo/src/${key}`];
  }
  writeFileSync(join(dist, ".vite/manifest.json"), JSON.stringify(manifest));
  writeFileSync(join(dist, ".vite/modules.json"), JSON.stringify(modules));
  return dist;
}

/** Entry 600 + App 300 + shared 200 load at start; the editor (5000) is lazy. */
const app = (shared: string[] = ["/repo/node_modules/@xterm/xterm/lib/xterm.mjs"]): Record<string, Chunk> => ({
  "index.html": { entry: true, bytes: 600, imports: ["_shared.js"], dynamic: ["_App.js"] },
  "_App.js": { name: "App", bytes: 300, imports: ["_shared.js"], dynamic: ["_Editor.js"] },
  "_shared.js": { bytes: 200, modules: shared },
  "_Editor.js": { name: "Editor", bytes: 5000, modules: ["/repo/node_modules/monaco-editor/esm/vs/editor/editor.api.js"] },
});
const limits = (startupJsBytes: number): Budget => ({ ...budget, startupJsBytes: { ...budget.startupJsBytes, budget: startupJsBytes } });

describe("lw_budget_file: docs/perf-budget.json holds the four numbers, each with 10% headroom", () => {
  for (const key of ["startupJsBytes", "installerBytes", "coldStartMs", "idleMemoryMB"] as const) {
    it(`${key} has a measured number and a budget 10% above it`, () => {
      const entry = budget[key] as { measured: number; budget: number };
      expect(entry.measured, key).toBeGreaterThan(0);
      expect(entry.budget, key).toBe(Math.ceil(entry.measured * 1.1));
    });
  }
});

describe("lw_startup_js: perf:check fails when the eager startup JS exceeds the budget", () => {
  it("counts the entry, the chunk it loads at once (App) and their static imports, not lazy chunks", () => {
    const dist = fixtureDist(app());
    expect(eagerFiles(dist, ["App"]).sort()).toEqual(["assets/App.js", "assets/index.js", "assets/shared.js"]);
    expect(checkStartup(dist, limits(1100))).toMatchObject({ ok: true, bytes: 1100 });
  });

  it("a fixture over the limit fails, naming the bytes and the budget", () => {
    const result = checkStartup(fixtureDist(app()), limits(1099));
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toMatch(/1100 bytes.*1099/);
  });

  it("a boot chunk missing from the manifest fails rather than counting less", () => {
    const result = checkStartup(fixtureDist(app()), { ...limits(5000), bootChunks: ["App", "Gone"] });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toMatch(/Gone/);
  });

  it("the npm run perf:check command exits non-zero on the over-limit fixture", () => {
    const dist = fixtureDist(app());
    const file = join(dist, "budget.json");
    writeFileSync(file, JSON.stringify(limits(1000)));
    const run = spawnSync("npm", ["run", "--silent", "perf:check", "--", "--dist", dist, "--budget", file], { cwd: ROOT, encoding: "utf8" });
    expect(run.status, run.stdout + run.stderr).toBe(1);
    expect(run.stdout + run.stderr).toMatch(/over budget/);
    writeFileSync(file, JSON.stringify(limits(2000)));
    const ok = spawnSync("npm", ["run", "--silent", "perf:check", "--", "--dist", dist, "--budget", file], { cwd: ROOT, encoding: "utf8" });
    expect(ok.status, ok.stdout + ok.stderr).toBe(0);
  }, 30_000);
});

describe("lw_lazy_heavy: Monaco, mermaid, pdfjs and mammoth stay out of the entry's eager graph", () => {
  it("the budget names the four libraries", () => {
    expect(budget.mustBeLazy).toEqual(expect.arrayContaining(["monaco-editor", "mermaid", "pdfjs-dist", "mammoth"]));
  });

  it("a lazy Monaco chunk passes", () => {
    expect(checkStartup(fixtureDist(app()), limits(5000)).ok).toBe(true);
  });

  for (const lib of ["monaco-editor", "mermaid", "pdfjs-dist", "mammoth"]) {
    it(`${lib} in an eager chunk fails, naming it`, () => {
      const result = checkStartup(fixtureDist(app([`/repo/node_modules/${lib}/dist/index.js`])), limits(5000));
      expect(result.ok).toBe(false);
      expect(result.problems.join("\n")).toContain(lib);
    });
  }
});

describe("lw_release_profile: src-tauri/Cargo.toml's release profile has the chosen settings", () => {
  const toml = readFileSync(resolve(ROOT, "src-tauri/Cargo.toml"), "utf8");
  const section = toml.split(/^\[profile\.release\]\s*$/m)[1]?.split(/^\[/m)[0] ?? "";
  const setting = (key: string) => section.match(new RegExp(`^${key}\\s*=\\s*(.+?)\\s*(#.*)?$`, "m"))?.[1];

  it("has a [profile.release] section", () => {
    expect(section).not.toBe("");
  });
  it.each([
    ["lto", "true"],
    ["codegen-units", "1"],
    ["strip", "true"],
  ])("%s = %s", (key, value) => {
    expect(setting(key)).toBe(value);
  });
  it("keeps the speed-first opt-level (no \"s\" or \"z\"): the terminal must not slow down", () => {
    expect(setting("opt-level")).toBeUndefined();
  });
});

describe("av_budget (AV1, L7): the Artifact panel stays out of the startup graph", () => {
  it("the budget names the panel's folder and its library", () => {
    expect(budget.mustBeLazy).toEqual(expect.arrayContaining(["src/components/artifact/", "src/lib/artifactViewer.ts"]));
  });
  it("an app path matches that path only, never a look-alike or a package", () => {
    expect(lazyEntryMatches("src/components/artifact/", "/repo/src/components/artifact/ArtifactPanel.tsx")).toBe(true);
    expect(lazyEntryMatches("src/components/artifact/", "C:\\repo\\src\\components\\artifact\\ArtifactPanel.tsx")).toBe(true);
    expect(lazyEntryMatches("src/components/artifact/", "/repo/src/components/artifact/ArtifactPanel.css?direct")).toBe(true);
    expect(lazyEntryMatches("src/lib/artifactViewer.ts", "/repo/src/lib/artifactViewer.ts")).toBe(true);
    expect(lazyEntryMatches("src/lib/artifactViewer.ts", "/repo/src/lib/artifactLinks.ts")).toBe(false);
    expect(lazyEntryMatches("src/components/artifact/", "/repo/src/components/artifacts/X.tsx")).toBe(false);
    expect(lazyEntryMatches("mermaid", "/repo/src/components/mermaid/X.tsx")).toBe(false);
  });
  it("the panel in an eager chunk fails, naming it; lazily it passes", () => {
    const panel = "/repo/src/components/artifact/ArtifactPanel.tsx";
    const lazy = app();
    lazy["_Editor.js"].modules = [panel];
    expect(checkStartup(fixtureDist(lazy), limits(1100)).ok).toBe(true);
    const result = checkStartup(fixtureDist(app([panel])), limits(1100));
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toMatch(/src\/components\/artifact\/ is in the startup graph/);
  });
});
