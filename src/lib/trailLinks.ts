/**
 * Story CT3: the paths in a Code trail file that are links
 * (`.ade/context/code-trail.md`, "Links and history"): relative import
 * specifiers and `path:line[:col]` text. Found only on the lines the editor
 * shows, and resolved one at a time, on hover or click, never for the whole
 * file. tsconfig aliases and Rust `mod`/`use` paths are out of scope.
 */
import { containingRoot } from "./relatedRepos";

export interface PathLink {
  kind: "import" | "location";
  /** The path as written. */
  target: string;
  targetLine: number | null;
  targetCol: number | null;
  /** Where the link is: 1-based, `endColumn` exclusive (Monaco's range). */
  line: number;
  startColumn: number;
  endColumn: number;
}

/** A place a link goes: a file of a root, at a line. */
export interface LinkTarget {
  root: string;
  path: string;
  line: number;
  column: number;
}

export interface LineSpan {
  startLineNumber: number;
  endLineNumber: number;
}

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"])(\.{1,2}\/[^'"\s]*)\1/g;
// A path with an extension and a line; not part of a longer word, path or URL.
const LOCATION = /(?<![\w/.:@-])((?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z0-9]+):(\d+)(?::(\d+))?/g;

/** The links on the lines of `ranges` (Monaco's visible ranges); no other line is read. */
export function findPathLinks(getLine: (n: number) => string, ranges: readonly LineSpan[]): PathLink[] {
  const out: PathLink[] = [];
  const seen = new Set<number>();
  for (const r of ranges) {
    for (let n = r.startLineNumber; n <= r.endLineNumber; n++) {
      if (seen.has(n)) continue;
      seen.add(n);
      const text = getLine(n);
      if (!text) continue;
      for (const m of text.matchAll(IMPORT)) {
        const start = m.index + m[0].length - 1 - m[2].length;
        out.push({ kind: "import", target: m[2], targetLine: null, targetCol: null, line: n, startColumn: start + 1, endColumn: start + 1 + m[2].length });
      }
      for (const m of text.matchAll(LOCATION)) {
        const line = Number(m[2]);
        if (line < 1) continue;
        out.push({
          kind: "location", target: m[1], targetLine: line, targetCol: m[3] ? Number(m[3]) || null : null,
          line: n, startColumn: m.index + 1, endColumn: m.index + 1 + m[0].length,
        });
      }
    }
  }
  return out.sort((a, b) => a.line - b.line || a.startColumn - b.startColumn);
}

/** The link under a position, or null. */
export function linkAt(links: readonly PathLink[], line: number, column: number): PathLink | null {
  return links.find((l) => l.line === line && column >= l.startColumn && column < l.endColumn) ?? null;
}

/** `dir/../x/./y` → `x/y`; null when it climbs above the root. */
function normalize(parts: string[]): string | null {
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === ".") continue;
    if (p === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(p);
  }
  return out.join("/");
}

const EXTENSIONS = [".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mjs", ".cjs"];
const INDEXES = ["index.ts", "index.tsx", "index.js", "index.jsx"];
const hasExtension = (p: string) => /\.[A-Za-z0-9]+$/.test(p.slice(p.lastIndexOf("/") + 1));

/**
 * Where `link` goes from the file `from`, or null when it is no link: an
 * import from the file's folder within its root (as written, then with each
 * TS/JS extension, then `index.*`); a location as an absolute path in a root,
 * else relative to the file's root first, then each other root. `exists` asks
 * whether a root's file is there (the tab caches it). Nothing outside `roots`.
 */
export async function resolvePathLink(
  link: PathLink,
  from: { root: string; path: string },
  roots: readonly string[],
  exists: (root: string, path: string) => Promise<boolean>,
): Promise<LinkTarget | null> {
  const at = (root: string, path: string): LinkTarget => ({ root, path, line: link.targetLine ?? 1, column: link.targetCol ?? 1 });
  if (link.kind === "import") {
    const dir = from.path.split("/").slice(0, -1);
    const base = normalize([...dir, ...link.target.split("/")]);
    if (base === null || base === "") return null;
    const tries = [
      ...(hasExtension(base) ? [base] : []),
      ...EXTENSIONS.map((e) => base + e),
      ...INDEXES.map((i) => `${base}/${i}`),
    ];
    for (const p of tries) if (await exists(from.root, p)) return at(from.root, p);
    return null;
  }
  if (link.target.startsWith("/")) {
    const root = containingRoot(link.target, roots);
    if (!root) return null;
    const path = normalize(link.target.slice(root.length + 1).split("/"));
    return path && (await exists(root, path)) ? at(root, path) : null;
  }
  const rel = normalize(link.target.split("/"));
  if (!rel) return null;
  for (const root of [from.root, ...roots.filter((r) => r !== from.root)]) {
    if (await exists(root, rel)) return at(root, rel);
  }
  return null;
}
