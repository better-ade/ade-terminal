import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  createTextSource, createTsSource, formatTrail, isTsPath, TRACE_MAX_ROWS,
  type TraceDefinition, type TraceLevel, type TraceMode, type TraceRow, type TraceSource, type TraceTarget,
} from "../../lib/trace";
import "./TracePane.css";

/**
 * Story CV2's Trace pane: a symbol's definition, its callers (or what it
 * calls), followed by hand one level at a time, with the trail of the path
 * taken. Loaded with React.lazy under the Changes panel's diff and the source
 * tab's file. It only reads: the IPC it uses is in `.ade/context/trace.md`.
 */
export interface TracePaneProps {
  /** The folder traced: the repository (Changes panel) or the source tab's root. */
  root: string;
  /** The symbol, with `path` relative to `root`. */
  target: TraceTarget;
  /** Paths (relative to `root`) the Changes panel lists; without it the pane asks `changes_status`. */
  changed?: ReadonlySet<string>;
  /**
   * Shows the pane's own trail (default). The Code trail tab hides it: its
   * history is the one trail there (story CT3).
   */
  showTrail?: boolean;
  onOpen: (path: string, line: number) => void;
  onClose: () => void;
}

interface Changes { root: string; files: { path: string }[] }

type Loaded = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; level: TraceLevel };
/** Expanded nodes by id (the row keys from the root, joined by "/"): their level, or null while loading. */
type Expanded = Record<string, TraceLevel | null>;

const ROOT = "";
const childId = (parent: string, row: TraceRow) => `${parent}/${row.key}`;
const isUnder = (id: string, ancestor: string) => id.startsWith(`${ancestor}/`);

/** The paths `changes_status` lists, made relative to `root`. */
async function changedUnder(root: string): Promise<Set<string>> {
  const data = await invoke<Changes | null>("changes_status", { dir: root });
  const out = new Set<string>();
  if (!data) return out;
  const base = root.replace(/\/+$/, "");
  for (const f of data.files) {
    const abs = `${data.root.replace(/\/+$/, "")}/${f.path}`;
    if (abs.startsWith(`${base}/`)) out.add(abs.slice(base.length + 1));
  }
  return out;
}

export default function TracePane({ root, target, changed, showTrail = true, onOpen, onClose }: TracePaneProps) {
  const [mode, setMode] = useState<TraceMode>("callers");
  const [source, setSource] = useState<TraceSource | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [definition, setDefinition] = useState<TraceDefinition | null | undefined>(undefined);
  const [top, setTop] = useState<Loaded>({ kind: "loading" });
  const [expanded, setExpanded] = useState<Expanded>({});
  // The node the trail ends at: the one expanded last.
  const [trailEnd, setTrailEnd] = useState(ROOT);
  const [ownChanged, setOwnChanged] = useState<ReadonlySet<string>>(new Set());
  const [copied, setCopied] = useState(false);
  const ts = isTsPath(target.path);

  // The source: the TypeScript project for TS and JS, text matches otherwise.
  // The pane holds its root's project while it shows it, and releases only
  // its own reference when it closes or moves on (`.ade/context/trace.md`).
  useEffect(() => {
    let stale = false;
    let release: (() => void) | null = null;
    setSource(null);
    setSourceError(null);
    if (!ts) {
      setSource(createTextSource(root));
      return;
    }
    import("../../lib/traceWorker")
      .then((m) => {
        const handle = m.acquireTsProject(root);
        if (stale) {
          handle.release();
          handle.project.catch(() => {});
          return null;
        }
        release = handle.release;
        return handle.project;
      })
      .then(
        (project) => { if (!stale && project) setSource(createTsSource(project, root)); },
        (e) => { if (!stale) setSourceError(String(e)); },
      );
    return () => {
      stale = true;
      release?.();
    };
  }, [root, target, ts]);

  // The source tab has no list of changed files: ask for one.
  useEffect(() => {
    if (changed) return;
    let stale = false;
    changedUnder(root).then((s) => { if (!stale) setOwnChanged(s); }, () => {});
    return () => { stale = true; };
  }, [changed, root]);

  // A new symbol, source or mode starts over.
  useEffect(() => {
    setExpanded({});
    setTrailEnd(ROOT);
    setTop({ kind: "loading" });
    setDefinition(undefined);
    if (!source) return;
    let stale = false;
    source.definition(target).then((d) => { if (!stale) setDefinition(d); }, () => { if (!stale) setDefinition(null); });
    const level = mode === "callers" ? source.callers(target) : source.calls(target);
    level.then(
      (l) => { if (!stale) setTop({ kind: "ready", level: l }); },
      (e) => { if (!stale) setTop({ kind: "error", message: String(e) }); },
    );
    return () => { stale = true; };
  }, [source, target, mode]);

  const changedSet = changed ?? ownChanged;
  const levelOf = (id: string): TraceLevel | null =>
    id === ROOT ? (top.kind === "ready" ? top.level : null) : expanded[id] ?? null;

  /** The trail: the target, then each row on the way to `trailEnd`. */
  const trail: { id: string; name: string }[] = [{ id: ROOT, name: target.name }];
  if (trailEnd !== ROOT) {
    let parent = ROOT;
    // Walk down level by level, by the row whose id leads to trailEnd.
    for (;;) {
      const level = levelOf(parent);
      const row = level?.rows.find((r) => {
        const id = childId(parent, r);
        return id === trailEnd || isUnder(trailEnd, id);
      });
      if (!row || !row.next) break;
      parent = childId(parent, row);
      trail.push({ id: parent, name: row.next.name });
      if (parent === trailEnd) break;
    }
  }

  const toggle = (parent: string, row: TraceRow) => {
    if (!source || !row.next) return;
    const id = childId(parent, row);
    if (id in expanded) {
      setExpanded((e) => Object.fromEntries(Object.entries(e).filter(([k]) => k !== id && !isUnder(k, id))));
      setTrailEnd((end) => (end === id || isUnder(end, id) ? parent : end));
      return;
    }
    setExpanded((e) => ({ ...e, [id]: null }));
    setTrailEnd(id);
    const next = row.next;
    (mode === "callers" ? source.callers(next) : source.calls(next)).then(
      (l) => setExpanded((e) => (id in e ? { ...e, [id]: l } : e)),
      () => setExpanded((e) => (id in e ? { ...e, [id]: { rows: [], truncated: false } } : e)),
    );
  };

  const backTo = (id: string) => {
    setExpanded((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !isUnder(k, id))));
    setTrailEnd(id);
  };

  const copyTrail = () => {
    const text = formatTrail(trail.map((s) => s.name), mode);
    navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {});
  };

  const renderLevel = (level: TraceLevel, parent: string, depth: number): ReactNode => (
    <>
      {level.rows.map((row) => {
        const id = childId(parent, row);
        const open = id in expanded;
        const child = expanded[id];
        return (
          <li key={id} className="tr-node">
            <div className="tr-row" style={{ paddingLeft: `calc(var(--space-3) + ${depth * 16}px)` }}>
              <button
                type="button"
                className="tr-twisty"
                aria-label={open ? `Collapse ${row.label}` : `Expand ${row.label}`}
                aria-expanded={open}
                disabled={!row.next}
                onClick={() => toggle(parent, row)}
              >
                {row.next ? (open ? "▾" : "▸") : ""}
              </button>
              <button type="button" className="tr-open" onClick={() => onOpen(row.path, row.line)}>
                <span className="tr-label">{row.label}</span>
                <span className="tr-loc">{row.path}:{row.line}</span>
                {changedSet.has(row.path) && <span className="tr-changed">changed</span>}
                {row.textMatch && <span className="tr-text-match">text match</span>}
                <span className="tr-line">{row.text}</span>
              </button>
            </div>
            {open && (
              <ul className="tr-tree">
                {child === null ? (
                  <li className="tr-muted" style={{ paddingLeft: `calc(var(--space-3) + ${(depth + 1) * 16 + 20}px)` }}>Tracing…</li>
                ) : child && child.rows.length === 0 ? (
                  <li className="tr-muted" style={{ paddingLeft: `calc(var(--space-3) + ${(depth + 1) * 16 + 20}px)` }}>
                    {mode === "callers" ? "No callers found." : "No calls found."}
                  </li>
                ) : (
                  child && renderLevel(child, id, depth + 1)
                )}
                {child?.truncated && <li className="tr-notice" role="status">{limitNotice}</li>}
              </ul>
            )}
          </li>
        );
      })}
    </>
  );

  const limitNotice = `Showing the first ${TRACE_MAX_ROWS} results.`;
  const count = top.kind === "ready" ? top.level.rows.length : null;

  return (
    <section className="tr-pane" aria-label="Trace">
      <header className="tr-header">
        <span className="tr-title">Trace</span>
        <code className="tr-symbol">{target.name}</code>
        <div className="tr-toggle" role="group" aria-label="Direction">
          <button type="button" aria-pressed={mode === "callers"} onClick={() => setMode("callers")}>Callers</button>
          <button type="button" aria-pressed={mode === "calls"} onClick={() => setMode("calls")}>Calls</button>
        </div>
        <span className="tr-precision">{ts ? "TypeScript · exact" : "text match"}</span>
        <span className="tr-spacer" />
        <button type="button" className="tr-close" aria-label="Close Trace" onClick={onClose}>✕</button>
      </header>

      {showTrail && <div className="tr-trail" aria-label="Trail">
        {trail.map((step, i) => (
          <span key={step.id} className="tr-step">
            {i > 0 && <span className="tr-arrow">{mode === "callers" ? "←" : "→"}</span>}
            <button type="button" aria-current={i === trail.length - 1 ? "step" : undefined} onClick={() => backTo(step.id)}>
              {step.name}
            </button>
          </span>
        ))}
        <span className="tr-spacer" />
        <button type="button" className="tr-copy" onClick={copyTrail}>{copied ? "Copied" : "Copy trail"}</button>
      </div>}

      <div className="tr-scroll">
        {sourceError && <div className="tr-notice" role="status">Couldn't load the TypeScript project: {sourceError}</div>}
        <div className="tr-section">Definition</div>
        {definition ? (
          <button type="button" className="tr-def" onClick={() => onOpen(definition.path, definition.line)}>
            <span className="tr-loc">{definition.path}:{definition.line}</span>
            <span className="tr-line">{definition.text}</span>
          </button>
        ) : (
          <div className="tr-muted tr-pad">{definition === null ? "No definition found." : "Looking…"}</div>
        )}

        <div className="tr-section">{mode === "callers" ? "Callers" : "Calls"}{count !== null && ` · ${count}`}</div>
        {top.kind === "loading" && <div className="tr-muted tr-pad">Tracing…</div>}
        {top.kind === "error" && <div className="tr-notice" role="status">Couldn't trace: {top.message}</div>}
        {top.kind === "ready" && (
          <ul className="tr-tree" aria-label={mode === "callers" ? "Callers" : "Calls"}>
            {top.level.rows.length === 0 && (
              <li className="tr-muted tr-pad">{mode === "callers" ? "No callers found." : "No calls found."}</li>
            )}
            {renderLevel(top.level, ROOT, 0)}
          </ul>
        )}
        {top.kind === "ready" && top.level.truncated && <div className="tr-notice" role="status">{limitNotice}</div>}
      </div>

      <footer className="tr-footer">
        Click a row to open that line · ▸ shows its {mode === "callers" ? "callers" : "calls"} · a Rust or Python symbol
        shows text match rows from git grep
      </footer>
    </section>
  );
}
