/**
 * Story CV2: trace the code path from a symbol. Two sources answer the same
 * three questions (where is it defined, who calls it, what does it call):
 *
 * - TypeScript and JavaScript: Monaco's bundled TypeScript worker, loaded with
 *   the repository's own files (`traceWorker.ts`, lazily). Exact.
 * - Every other language: `git grep -w` in Rust (`trace_grep`,
 *   `trace_calls_text`), the rows labelled "text match".
 *
 * Paths are relative to the repository root. Line and column are 1-based.
 * The IPC contract is in `.ade/context/trace.md`.
 */
import { invoke } from "@tauri-apps/api/core";

/** The most rows one level shows; more gives a notice (story CV2's limit). */
export const TRACE_MAX_ROWS = 200;

export type TraceMode = "callers" | "calls";

/** A symbol to trace: its name and where it was picked. */
export interface TraceTarget {
  name: string;
  path: string;
  line: number;
  column: number;
}

export interface TraceRow {
  /** Stable within a level: path and line. */
  key: string;
  /** The enclosing function ("BinaryView()") for a caller, the callee for a call. */
  label: string;
  path: string;
  line: number;
  /** The line itself, trimmed. */
  text: string;
  textMatch: boolean;
  /** What ▸ traces next, or null when there is nothing to follow. */
  next: TraceTarget | null;
}

export interface TraceLevel {
  rows: TraceRow[];
  truncated: boolean;
}

export interface TraceDefinition {
  label: string;
  path: string;
  line: number;
  text: string;
  textMatch: boolean;
}

export interface TraceSource {
  precision: "exact" | "text";
  definition(t: TraceTarget): Promise<TraceDefinition | null>;
  /** Story CT3: every definition, for a Code trail jump; several are a choice. */
  definitions(t: TraceTarget): Promise<TraceDefinition[]>;
  callers(t: TraceTarget): Promise<TraceLevel>;
  calls(t: TraceTarget): Promise<TraceLevel>;
}

// --- the TypeScript language service, as far as tracing uses it ----------

interface TextSpan { start: number; length: number }
interface DefinitionInfo { fileName: string; textSpan: TextSpan; name: string; kind: string }
interface ReferenceEntry { fileName: string; textSpan: TextSpan }
export interface NavigationTree {
  text: string;
  kind: string;
  spans: TextSpan[];
  nameSpan?: TextSpan;
  childItems?: NavigationTree[];
}

/** The TypeScriptWorker methods tracing calls (Monaco's `tsWorker.js`). */
export interface TsService {
  getDefinitionAtPosition(fileName: string, offset: number): Promise<readonly DefinitionInfo[] | undefined>;
  getReferencesAtPosition(fileName: string, offset: number): Promise<readonly ReferenceEntry[] | undefined>;
  getNavigationTree(fileName: string): Promise<NavigationTree | undefined>;
}

/** A TypeScript project over a repository's files. */
export interface TsProject {
  service: TsService;
  /** The files loaded, by path relative to the root. */
  files: Record<string, string>;
  /** True when the repository had more files than the project loads. */
  truncated: boolean;
  dispose(): void;
}

/**
 * Compiler options for the trace project: JS and JSX alongside TS, modern
 * module resolution so `../lib/x` finds `x.ts`. Numbers are TypeScript's
 * enums (JsxEmit.Preserve, ScriptTarget.ESNext, ModuleKind.ESNext,
 * ModuleResolutionKind.Bundler).
 */
export const TRACE_COMPILER_OPTIONS = {
  allowJs: true,
  checkJs: false,
  jsx: 1,
  target: 99,
  module: 99,
  moduleResolution: 100,
  allowNonTsExtensions: true,
  noEmit: true,
  skipLibCheck: true,
};

const TS_FILE = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i;
/** Generated folders are never traced into. Git-ignored files are left out by `trace_sources`. */
const GENERATED = /(^|\/)(node_modules|target|dist|\.git)\//;

/** True when a path is TypeScript or JavaScript, so the exact source applies. */
export function isTsPath(path: string): boolean {
  return TS_FILE.test(path);
}

export function isGenerated(path: string): boolean {
  return GENERATED.test(path);
}

/** The worker's file name for `rel` under `root`. */
export function fileUri(root: string, rel: string): string {
  return `file://${root.replace(/\/+$/, "")}/${rel}`;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

const FUNCTION_KINDS = new Set(["function", "local function", "method", "constructor", "getter", "setter"]);
const VARIABLE_KINDS = new Set(["const", "let", "var", "local var", "property", "class", "interface", "type", "enum"]);
/** After a variable's name: `= (...) =>`, `= async x =>`, `= function`. */
const FUNCTION_VALUE = /^\s*(:[^=;]*)?=\s*(async\s+)?(function\b|\([^)]*\)\s*(:[^=]*)?=>|[A-Za-z_$][\w$]*\s*=>)/;
const CALL = /([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\s*\(|<([A-Z][\w$]*)/g;
const NOT_CALLS = new Set(["if", "for", "while", "switch", "catch", "return", "function", "typeof", "new", "await", "super", "import"]);

/** The exact source, over a TypeScript project. */
export function createTsSource(project: TsProject, root: string): TraceSource {
  const { service, files } = project;
  const prefix = fileUri(root, "");
  const starts = new Map<string, number[]>();
  const trees = new Map<string, Promise<NavigationTree | undefined>>();

  const relOf = (fileName: string) => (fileName.startsWith(prefix) ? fileName.slice(prefix.length) : null);
  const inProject = (rel: string | null): rel is string => rel !== null && rel in files && !isGenerated(rel);
  const startsOf = (rel: string) => {
    let s = starts.get(rel);
    if (!s) { s = lineStarts(files[rel]); starts.set(rel, s); }
    return s;
  };
  const offsetOf = (rel: string, line: number, column: number) => (startsOf(rel)[line - 1] ?? 0) + column - 1;
  const positionOf = (rel: string, offset: number) => {
    const s = startsOf(rel);
    let lo = 0, hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid] <= offset) lo = mid; else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - s[lo] + 1 };
  };
  const lineText = (rel: string, line: number) => {
    const s = startsOf(rel);
    const text = files[rel];
    return text.slice(s[line - 1], (s[line] ?? text.length + 1) - 1).replace(/\r$/, "").trim();
  };
  const tree = (rel: string) => {
    let t = trees.get(rel);
    if (!t) { t = service.getNavigationTree(prefix + rel); trees.set(rel, t); }
    return t;
  };
  const isFunctionItem = (rel: string, item: NavigationTree) => {
    if (FUNCTION_KINDS.has(item.kind)) return true;
    if (!item.nameSpan || !["const", "let", "var", "local var", "property"].includes(item.kind)) return false;
    const end = item.nameSpan.start + item.nameSpan.length;
    return FUNCTION_VALUE.test(files[rel].slice(end, end + 200));
  };
  /** The items containing `offset`, outermost first, the root left out. */
  const chainAt = async (rel: string, offset: number) => {
    const chain: NavigationTree[] = [];
    let item = await tree(rel);
    while (item) {
      const inside: NavigationTree | undefined = (item.childItems ?? []).find((c) =>
        c.spans.some((s) => offset >= s.start && offset < s.start + s.length));
      if (!inside) break;
      chain.push(inside);
      item = inside;
    }
    return chain;
  };
  const targetOf = (rel: string, item: NavigationTree): TraceTarget | null => {
    if (!item.nameSpan) return null;
    return { name: item.text, path: rel, ...positionOf(rel, item.nameSpan.start) };
  };
  const definitions = async (t: TraceTarget) => {
    if (!inProject(t.path)) return [];
    const defs = await service.getDefinitionAtPosition(prefix + t.path, offsetOf(t.path, t.line, t.column));
    return (defs ?? []).filter((d) => inProject(relOf(d.fileName)));
  };
  const definitionRows = async (t: TraceTarget): Promise<TraceDefinition[]> =>
    (await definitions(t)).map((d) => {
      const rel = relOf(d.fileName)!;
      const { line } = positionOf(rel, d.textSpan.start);
      return { label: d.name || t.name, path: rel, line, text: lineText(rel, line), textMatch: false };
    });
  const cap = (rows: TraceRow[]): TraceLevel => ({ rows: rows.slice(0, TRACE_MAX_ROWS), truncated: rows.length > TRACE_MAX_ROWS });

  return {
    precision: "exact",

    async definition(t) {
      return (await definitionRows(t))[0] ?? null;
    },

    definitions: definitionRows,

    async callers(t) {
      if (!inProject(t.path)) return { rows: [], truncated: false };
      const fileName = prefix + t.path;
      const offset = offsetOf(t.path, t.line, t.column);
      const [refs, defs] = await Promise.all([
        service.getReferencesAtPosition(fileName, offset),
        service.getDefinitionAtPosition(fileName, offset),
      ]);
      const isDef = new Set((defs ?? []).map((d) => `${d.fileName}#${d.textSpan.start}`));
      const rows: TraceRow[] = [];
      const seen = new Set<string>();
      for (const ref of refs ?? []) {
        const rel = relOf(ref.fileName);
        if (!inProject(rel) || isDef.has(`${ref.fileName}#${ref.textSpan.start}`)) continue;
        const chain = await chainAt(rel, ref.textSpan.start);
        const innermost = chain[chain.length - 1];
        // An import or export specifier names the symbol; it doesn't use it.
        if (innermost?.kind === "alias") continue;
        const { line } = positionOf(rel, ref.textSpan.start);
        const key = `${rel}:${line}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const fn = [...chain].reverse().find((i) => i.nameSpan && isFunctionItem(rel, i));
        const holder = fn ?? [...chain].reverse().find((i) => i.nameSpan && VARIABLE_KINDS.has(i.kind));
        rows.push({
          key,
          label: holder ? (fn ? `${holder.text}()` : holder.text) : "(top level)",
          path: rel,
          line,
          text: lineText(rel, line),
          textMatch: false,
          next: holder ? targetOf(rel, holder) : null,
        });
      }
      rows.sort((a, b) => (a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1));
      return cap(rows);
    },

    async calls(t) {
      const [d] = await definitions(t);
      if (!d) return { rows: [], truncated: false };
      const rel = relOf(d.fileName)!;
      const chain = await chainAt(rel, d.textSpan.start);
      const item = [...chain].reverse().find((i) => i.nameSpan && i.nameSpan.start <= d.textSpan.start
        && d.textSpan.start < i.nameSpan.start + i.nameSpan.length);
      if (!item) return { rows: [], truncated: false };
      const self = `${d.fileName}#${d.textSpan.start}`;
      const rows: TraceRow[] = [];
      const seen = new Set<string>([self]);
      for (const span of item.spans) {
        const body = files[rel].slice(span.start, span.start + span.length);
        CALL.lastIndex = 0;
        for (let m = CALL.exec(body); m; m = CALL.exec(body)) {
          const name = m[1] ?? m[2];
          if (NOT_CALLS.has(name)) continue;
          const at = span.start + m.index + m[0].indexOf(name, m[1] ? 0 : 1);
          const [callee] = (await service.getDefinitionAtPosition(d.fileName, at)) ?? [];
          if (!callee) continue;
          const crel = relOf(callee.fileName);
          const key = `${callee.fileName}#${callee.textSpan.start}`;
          if (!inProject(crel) || seen.has(key)) continue;
          seen.add(key);
          const pos = positionOf(crel, callee.textSpan.start);
          const calleeItem = (await chainAt(crel, callee.textSpan.start)).reverse()
            .find((i) => i.nameSpan?.start === callee.textSpan.start);
          const fn = calleeItem ? isFunctionItem(crel, calleeItem) : FUNCTION_KINDS.has(callee.kind);
          rows.push({
            key: `${crel}:${pos.line}`,
            label: fn ? `${callee.name}()` : callee.name,
            path: crel,
            line: pos.line,
            text: lineText(crel, pos.line),
            textMatch: false,
            next: { name: callee.name, path: crel, ...pos },
          });
        }
      }
      return cap(rows);
    },
  };
}

// --- text matches, from Rust's git grep ---------------------------------

interface TextHits {
  hits: { path: string; line: number; text: string; enclosing: { name: string; line: number } | null; definition: boolean }[];
  truncated: boolean;
}
interface TextCalls {
  calls: { name: string; line: number; text: string }[];
  truncated: boolean;
}

/** The text-match source: `git grep -w` through `trace_grep` and `trace_calls_text`. */
export function createTextSource(root: string): TraceSource {
  const grep = (name: string) => invoke<TextHits>("trace_grep", { root, name });
  const definitionsOf = async (t: TraceTarget) => {
    const { hits } = await grep(t.name);
    const defs = hits.filter((h) => h.definition && !isGenerated(h.path));
    // The definition in the file the symbol was picked from wins.
    const here = defs.filter((h) => h.path === t.path);
    return here.length > 0 ? here : defs;
  };
  const definitionOf = async (t: TraceTarget) => (await definitionsOf(t))[0] ?? null;
  return {
    precision: "text",

    async definition(t) {
      const d = await definitionOf(t);
      return d && { label: t.name, path: d.path, line: d.line, text: d.text.trim(), textMatch: true };
    },

    async definitions(t) {
      return (await definitionsOf(t)).map((d) => ({ label: t.name, path: d.path, line: d.line, text: d.text.trim(), textMatch: true }));
    },

    async callers(t) {
      const { hits, truncated } = await grep(t.name);
      const rows: TraceRow[] = hits
        .filter((h) => !h.definition && !isGenerated(h.path))
        .map((h) => ({
          key: `${h.path}:${h.line}`,
          label: h.enclosing ? `${h.enclosing.name}()` : "(top level)",
          path: h.path,
          line: h.line,
          text: h.text.trim(),
          textMatch: true,
          next: h.enclosing ? { name: h.enclosing.name, path: h.path, line: h.enclosing.line, column: 1 } : null,
        }));
      return { rows: rows.slice(0, TRACE_MAX_ROWS), truncated: truncated || rows.length > TRACE_MAX_ROWS };
    },

    async calls(t) {
      const d = await definitionOf(t);
      if (!d) return { rows: [], truncated: false };
      const { calls, truncated } = await invoke<TextCalls>("trace_calls_text", { root, path: d.path, line: d.line });
      const rows: TraceRow[] = calls.map((c) => ({
        key: `${d.path}:${c.line}:${c.name}`,
        label: `${c.name}()`,
        path: d.path,
        line: c.line,
        text: c.text.trim(),
        textMatch: true,
        next: { name: c.name, path: d.path, line: c.line, column: 1 },
      }));
      return { rows: rows.slice(0, TRACE_MAX_ROWS), truncated: truncated || rows.length > TRACE_MAX_ROWS };
    },
  };
}

/** The trail as text: callers read up the stack, calls down it. */
export function formatTrail(steps: string[], mode: TraceMode): string {
  return steps.join(mode === "callers" ? " ← " : " → ");
}
