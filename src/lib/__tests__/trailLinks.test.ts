import { describe, it, expect, vi } from "vitest";
import { findPathLinks, linkAt, resolvePathLink } from "../trailLinks";

/**
 * Story CT3: paths in a Code trail file are links (`.ade/context/code-trail.md`,
 * "Links and history"). Found only for the visible lines; resolved on demand.
 */

const ROOTS = ["/w/app", "/w/api"];
const FILES = new Set([
  "/w/app/src/lib/git.ts",
  "/w/app/src/lib/trace/index.ts",
  "/w/app/src/components/View.tsx",
  "/w/api/src-tauri/src/git.rs",
]);
const exists = async (root: string, path: string) => FILES.has(`${root}/${path}`);
const FROM = { root: "/w/app", path: "src/components/View.tsx" };

describe("ln_paths_visible_only", () => {
  it("reads only the lines in the visible ranges", () => {
    const text = Array.from({ length: 1000 }, (_, i) => `import x${i} from "../lib/git";`);
    const getLine = vi.fn((n: number) => text[n - 1]);
    const links = findPathLinks(getLine, [{ startLineNumber: 10, endLineNumber: 12 }, { startLineNumber: 500, endLineNumber: 500 }]);
    expect(getLine.mock.calls.map((c) => c[0]).sort((a, b) => a - b)).toEqual([10, 11, 12, 500]);
    expect(links.map((l) => l.line)).toEqual([10, 11, 12, 500]);
  });

  it("finds relative import specifiers and path:line text, with their columns", () => {
    const lines = [
      `import { readChanges } from '../lib/git';`,
      `const t = await import("../lib/trace");`,
      `const r = require('./View');`,
      `import React from "react";`,
      `// see src-tauri/src/git.rs:12 and https://example.com:443/x`,
    ];
    const links = findPathLinks((n) => lines[n - 1], [{ startLineNumber: 1, endLineNumber: 5 }]);
    expect(links.map((l) => [l.kind, l.target, l.line])).toEqual([
      ["import", "../lib/git", 1],
      ["import", "../lib/trace", 2],
      ["import", "./View", 3],
      ["location", "src-tauri/src/git.rs", 5],
    ]);
    const git = links[0];
    expect(lines[0].slice(git.startColumn - 1, git.endColumn - 1)).toBe("../lib/git");
    const loc = links[3];
    expect(lines[4].slice(loc.startColumn - 1, loc.endColumn - 1)).toBe("src-tauri/src/git.rs:12");
    expect(loc.targetLine).toBe(12);
    expect(linkAt(links, 5, loc.startColumn + 3)).toBe(loc);
    expect(linkAt(links, 5, 1)).toBeNull();
  });

  it("'../lib/git' resolves to lib/git.ts", async () => {
    const [link] = findPathLinks(() => `import { a } from '../lib/git';`, [{ startLineNumber: 1, endLineNumber: 1 }]);
    expect(await resolvePathLink(link, FROM, ROOTS, exists)).toEqual({ root: "/w/app", path: "src/lib/git.ts", line: 1, column: 1 });
  });

  it("a directory resolves to its index.ts", async () => {
    const [link] = findPathLinks(() => `import "../lib/trace";`, [{ startLineNumber: 1, endLineNumber: 1 }]);
    expect(await resolvePathLink(link, FROM, ROOTS, exists)).toEqual({ root: "/w/app", path: "src/lib/trace/index.ts", line: 1, column: 1 });
  });

  it("src-tauri/src/git.rs:12 resolves to line 12 in another root", async () => {
    const [link] = findPathLinks(() => `see src-tauri/src/git.rs:12:4`, [{ startLineNumber: 1, endLineNumber: 1 }]);
    expect(await resolvePathLink(link, FROM, ROOTS, exists)).toEqual({ root: "/w/api", path: "src-tauri/src/git.rs", line: 12, column: 4 });
  });

  it("an absolute path inside a root resolves; one outside the roots is no link", async () => {
    const [inside] = findPathLinks(() => `at /w/app/src/lib/git.ts:7`, [{ startLineNumber: 1, endLineNumber: 1 }]);
    expect(await resolvePathLink(inside, FROM, ROOTS, exists)).toEqual({ root: "/w/app", path: "src/lib/git.ts", line: 7, column: 1 });
    const [outside] = findPathLinks(() => `at /etc/hosts.txt:3`, [{ startLineNumber: 1, endLineNumber: 1 }]);
    const probe = vi.fn(exists);
    expect(await resolvePathLink(outside, FROM, ROOTS, probe)).toBeNull();
    expect(probe).not.toHaveBeenCalled();
  });

  it("an import climbing out of its root, or to a missing file, is no link", async () => {
    const [escape] = findPathLinks(() => `import "../../../../etc/x";`, [{ startLineNumber: 1, endLineNumber: 1 }]);
    expect(await resolvePathLink(escape, FROM, ROOTS, exists)).toBeNull();
    const [missing] = findPathLinks(() => `import "./Nope";`, [{ startLineNumber: 1, endLineNumber: 1 }]);
    expect(await resolvePathLink(missing, FROM, ROOTS, exists)).toBeNull();
  });
});
