import { describe, it, expect, vi, afterEach } from "vitest";
import { createThrottle, isWatchedChange, REFRESH_MS, signature, splitPath, relativeTime } from "../changes";

afterEach(() => { vi.useRealTimers(); });

describe("cv_live_refresh: which events refresh, and how often", () => {
  const root = "/work/repo";

  it("a change in the working tree counts", () => {
    expect(isWatchedChange(root, "/work/repo/src/a.ts", [])).toBe(true);
    expect(isWatchedChange(root, "/work/repo/README.md", [])).toBe(true);
  });

  it(".git internals, node_modules and ignored paths don't", () => {
    expect(isWatchedChange(root, "/work/repo/.git/index", [])).toBe(false);
    expect(isWatchedChange(root, "/work/repo/.git", [])).toBe(false);
    expect(isWatchedChange(root, "/work/repo/node_modules/x/index.js", [])).toBe(false);
    expect(isWatchedChange(root, "/work/repo/pkg/node_modules/y.js", [])).toBe(false);
    expect(isWatchedChange(root, "/work/repo/target/debug/out", ["target/"])).toBe(false);
    expect(isWatchedChange(root, "/work/repo/.env", [".env"])).toBe(false);
    // Whole components: target2 is not under target/.
    expect(isWatchedChange(root, "/work/repo/target2/a", ["target/"])).toBe(true);
    // .gitignore itself is a change.
    expect(isWatchedChange(root, "/work/repo/.gitignore", [])).toBe(true);
  });

  it("a path outside the repository, or none, doesn't", () => {
    expect(isWatchedChange(root, "/work/other/a.ts", [])).toBe(false);
    expect(isWatchedChange(root, "/work/repository/a.ts", [])).toBe(false);
    expect(isWatchedChange(root, undefined, [])).toBe(false);
  });

  it("a burst of events gives one refresh per 500 ms", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const t = createThrottle(run, REFRESH_MS);
    expect(REFRESH_MS).toBe(500);
    for (let i = 0; i < 20; i++) t.poke();
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(REFRESH_MS);
    expect(run).toHaveBeenCalledTimes(1);
    // A steady stream for 1.5 s: at most one run per window.
    for (let ms = 0; ms < 1500; ms += 50) {
      t.poke();
      vi.advanceTimersByTime(50);
    }
    vi.advanceTimersByTime(REFRESH_MS);
    expect(run.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(run.mock.calls.length).toBeLessThanOrEqual(5);
    // Cancelled: a pending run never comes.
    const before = run.mock.calls.length;
    t.poke();
    t.cancel();
    vi.advanceTimersByTime(REFRESH_MS * 2);
    expect(run).toHaveBeenCalledTimes(before);
  });
});

describe("helpers", () => {
  it("a signature changes when the file does", () => {
    const f = { path: "a", oldPath: null, status: "M", added: 1, removed: 0, binary: false, mtimeMs: 10 };
    expect(signature(f)).not.toBe(signature({ ...f, mtimeMs: 11 }));
    expect(signature(f)).toBe(signature({ ...f }));
  });

  it("splits a path into its folder and its name", () => {
    expect(splitPath("src/lib/a.ts")).toEqual(["src/lib/", "a.ts"]);
    expect(splitPath("a.ts")).toEqual(["", "a.ts"]);
  });

  it("says how long ago, briefly", () => {
    const now = 1_000_000_000;
    expect(relativeTime(now - 2_000, now)).toBe("now");
    expect(relativeTime(now - 30_000, now)).toBe("30s");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5m");
    expect(relativeTime(now - 3 * 3600_000, now)).toBe("3h");
    expect(relativeTime(now - 2 * 86400_000, now)).toBe("2d");
  });
});
