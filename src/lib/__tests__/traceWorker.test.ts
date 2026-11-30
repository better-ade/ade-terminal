import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Story CV2, tr_follow_up ("closing the pane ends the worker"): a project load
 * that finishes after the pane has closed must leave no TypeScript worker
 * running. Monaco's worker factory and the Tauri bridge are replaced; the
 * code under test is lib/traceWorker itself.
 */

const h = vi.hoisted(() => ({
  pending: [] as ((v: unknown) => void)[],
  workers: [] as { dispose: ReturnType<typeof vi.fn> }[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    if (cmd !== "trace_sources") throw new Error(`unexpected command: ${cmd}`);
    return new Promise((resolve) => h.pending.push(resolve));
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

import { loadTsProject, disposeTsProject } from "../traceWorker";

const SOURCES = { files: [{ path: "a.ts", text: "export const a = 1;\n" }], truncated: false };
const live = () => h.workers.filter((w) => w.dispose.mock.calls.length === 0).length;
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  disposeTsProject();
  h.pending = [];
  h.workers = [];
  (self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
    getWorker: () => ({ postMessage: vi.fn() }),
  };
});

describe("tr_follow_up: the worker does not outlive the pane", () => {
  it("a load that finishes after the pane closed starts no worker that stays running", async () => {
    const load = loadTsProject("/repo");
    load.catch(() => {});
    await settle();
    disposeTsProject(); // the pane closes while trace_sources is still reading
    h.pending[0](SOURCES);
    await load.then(() => {}, () => {});
    await settle();
    expect(live()).toBe(0);
  });

  it("a close during one pane's load does not end the next pane's worker", async () => {
    const first = loadTsProject("/repo");
    first.catch(() => {});
    await settle();
    disposeTsProject();
    const second = loadTsProject("/repo");
    await settle();
    h.pending[0](SOURCES);
    h.pending[1](SOURCES);
    await expect(first).rejects.toThrow(/closed/);
    const project = await second;
    expect(project.files["a.ts"]).toContain("export const a");
    expect(live()).toBe(1);
    project.dispose();
    expect(live()).toBe(0);
  });

  it("two loads at once share one worker", async () => {
    const a = loadTsProject("/repo");
    const b = loadTsProject("/repo");
    await settle();
    h.pending[0](SOURCES);
    h.pending[1](SOURCES);
    await Promise.all([a, b]);
    expect(h.workers.length).toBe(1);
  });
});
