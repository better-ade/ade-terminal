import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Story CV2, tr_follow_up ("closing the pane ends the worker"), and story CT3,
 * ln_worker_refcount (`.ade/context/trace.md`, "Worker ownership"): one
 * TypeScript project per root, reference-counted by its users, kept in an LRU
 * of 2. Monaco's worker factory and the Tauri bridge are replaced; the code
 * under test is lib/traceWorker itself.
 */

const h = vi.hoisted(() => ({
  pending: [] as { root: string; resolve: (v: unknown) => void }[],
  workers: [] as { dispose: ReturnType<typeof vi.fn> }[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string, args: { root: string }) => {
    if (cmd !== "trace_sources") throw new Error(`unexpected command: ${cmd}`);
    return new Promise((resolve) => h.pending.push({ root: args.root, resolve }));
  }),
}));
vi.mock("monaco-editor", () => ({
  editor: {
    createWebWorker: vi.fn(() => {
      const w = {
        dispose: vi.fn(),
        getProxy: vi.fn(async () => ({ updateExtraLibs: vi.fn(async () => {}) })),
      };
      h.workers.push(w);
      return w;
    }),
  },
}));
vi.mock("../../components/editor/monacoSetup", () => ({}));

import { acquireTsProject, disposeAllTsProjects, TS_PROJECTS_MAX } from "../traceWorker";

const SOURCES = { files: [{ path: "a.ts", text: "export const a = 1;\n" }], truncated: false };
const live = () => h.workers.filter((w) => w.dispose.mock.calls.length === 0).length;
const settle = () => new Promise((r) => setTimeout(r, 0));
/** Answers every pending `trace_sources`. */
const answer = async () => {
  await settle();
  for (const p of h.pending.splice(0)) p.resolve(SOURCES);
  await settle();
};
/** A loaded project for `root`, and its handle. */
async function held(root: string) {
  const handle = acquireTsProject(root);
  await answer();
  await handle.project;
  return handle;
}

beforeEach(() => {
  disposeAllTsProjects();
  h.pending = [];
  h.workers = [];
  (self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
    getWorker: () => ({ postMessage: vi.fn() }),
  };
});

describe("tr_follow_up: the worker does not outlive the pane", () => {
  it("a load released before it finishes starts no worker", async () => {
    const handle = acquireTsProject("/repo");
    handle.project.catch(() => {});
    await settle();
    handle.release(); // the pane closes while trace_sources is still reading
    await answer();
    await expect(handle.project).rejects.toThrow(/closed/);
    expect(h.workers.length).toBe(0);
  });

  it("a close during one pane's load does not end the next pane's project", async () => {
    const first = acquireTsProject("/repo");
    first.project.catch(() => {});
    await settle();
    first.release();
    const second = acquireTsProject("/repo");
    await answer();
    await expect(first.project).rejects.toThrow(/closed/);
    const project = await second.project;
    expect(project.files["a.ts"]).toContain("export const a");
    expect(live()).toBe(1);
  });

  it("two users of one root share one worker", async () => {
    const a = acquireTsProject("/repo");
    const b = acquireTsProject("/repo");
    await answer();
    await Promise.all([a.project, b.project]);
    expect(h.workers.length).toBe(1);
  });
});

describe("ln_worker_refcount", () => {
  it("closing one Trace pane doesn't dispose a project another user holds", async () => {
    const tab = await held("/w/app");
    const pane = await held("/w/app");
    pane.release();
    expect(live()).toBe(1);
    // Even when other roots push it past the LRU's size.
    (await held("/w/api")).release();
    (await held("/w/docs")).release();
    (await held("/w/web")).release();
    expect(h.workers[0].dispose).not.toHaveBeenCalled();
    tab.release();
  });

  it("releasing twice drops only one reference", async () => {
    const tab = await held("/w/app");
    const pane = await held("/w/app");
    pane.release();
    pane.release();
    (await held("/w/api")).release();
    (await held("/w/docs")).release();
    expect(h.workers[0].dispose).not.toHaveBeenCalled();
    tab.release();
  });

  it("the LRU keeps 2 unreferenced projects and evicts the least recently used", async () => {
    expect(TS_PROJECTS_MAX).toBe(2);
    (await held("/w/a")).release();
    (await held("/w/b")).release();
    expect(live()).toBe(2);
    (await held("/w/a")).release(); // a is used again: b is now the oldest
    expect(h.workers.length).toBe(2);
    (await held("/w/c")).release();
    expect(live()).toBe(2);
    expect(h.workers[1].dispose).toHaveBeenCalledTimes(1); // b
    expect(h.workers[0].dispose).not.toHaveBeenCalled(); // a
  });

  it("evicts only unreferenced projects, even when more than 2 are held", async () => {
    const a = await held("/w/a");
    const b = await held("/w/b");
    const c = await held("/w/c");
    const d = await held("/w/d");
    expect(live()).toBe(4); // all held: none is evicted
    a.release();
    b.release();
    expect(live()).toBe(4); // two idle fit the LRU
    c.release();
    expect(live()).toBe(3);
    expect(h.workers[0].dispose).toHaveBeenCalledTimes(1); // a, the oldest idle
    expect(h.workers[3].dispose).not.toHaveBeenCalled(); // d, still held
    d.release();
    expect(live()).toBe(2);
  });

  it("a held root's project is refreshed, not restarted, by a new user", async () => {
    const a = await held("/w/app");
    const b = await held("/w/app");
    expect(h.workers.length).toBe(1);
    a.release();
    b.release();
  });
});
