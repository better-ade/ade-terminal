import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { TRACE_MAX_ROWS, type TraceTarget } from "../../lib/trace";
import type { Repo } from "../../lib/relatedRepos";
import { useDragWidth } from "../../hooks/useDragWidth";

// CV2's pane, loaded on the first trace (`docs/perf-budget.json` mustBeLazy).
const TracePane = lazy(() => import("../trace/TracePane"));

/** The width's localStorage key, app-wide (`.ade/context/code-trail.md`). */
export const TRACE_WIDTH_KEY = "ade-codetrail-trace-width";
const MIN_WIDTH = 200;
const MAX_WIDTH = 600;
const DEFAULT_WIDTH = 300;

/** What the column traces: a name, in the repository that holds its file. */
export interface TraceAt {
  root: string;
  target: TraceTarget;
}

/** A `trace_grep` hit (`.ade/context/trace.md`). */
interface TextHit { path: string; line: number; text: string }

type Found = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; hits: TextHit[]; truncated: boolean };

/**
 * Story CT4: the Code trail tab's right column. CV2's Trace pane for the name
 * traced (⌥⇧H, the context menu's Trace, or a ⌘-click jump), in the file's own
 * repository; "In other repositories", collapsed until opened, lists
 * `trace_grep`'s text matches in every other registered root. The tab's Trail
 * (`children`) goes last. Resized by its left edge, collapsible.
 *
 * Story CT12: with nothing traced the column holds the Trail alone, and is not
 * there at all when the Trail has no steps either.
 */
export default function TraceColumn({ trace, others, changed, onOpen, onOpenOther, onClose, children }: {
  trace: TraceAt | null;
  /** The registered roots other than the traced one. */
  others: Repo[];
  /** The traced repository's changed paths. */
  changed?: ReadonlySet<string>;
  /** A row of the traced repository: `path` relative to `trace.root`. */
  onOpen: (path: string, line: number) => void;
  /** A row of another repository. */
  onOpenOther: (root: string, path: string, line: number) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const { width, onDragStart } = useDragWidth(MIN_WIDTH, MAX_WIDTH, DEFAULT_WIDTH, { storageKey: TRACE_WIDTH_KEY });
  const [collapsed, setCollapsed] = useState(false);
  const [othersOpen, setOthersOpen] = useState(false);
  const [found, setFound] = useState<Record<string, Found>>({});
  const name = trace?.target.name ?? null;
  const roots = others.map((r) => r.root).join("\0");

  // Searched only while the section is open (and the column shown).
  useEffect(() => {
    setFound({});
    if (!othersOpen || collapsed || !name) return;
    let stale = false;
    for (const root of roots ? roots.split("\0") : []) {
      setFound((f) => ({ ...f, [root]: { kind: "loading" } }));
      invoke<{ hits: TextHit[]; truncated: boolean }>("trace_grep", { root, name }).then(
        (r) => { if (!stale) setFound((f) => ({ ...f, [root]: { kind: "ready", hits: r.hits.slice(0, TRACE_MAX_ROWS), truncated: r.truncated || r.hits.length > TRACE_MAX_ROWS } })); },
        (e) => { if (!stale) setFound((f) => ({ ...f, [root]: { kind: "error", message: String(e) } })); },
      );
    }
    return () => { stale = true; };
  }, [othersOpen, collapsed, name, trace, roots]);

  // Nothing traced: no header, pane or "In other repositories"; only the Trail.
  if (!trace) {
    if (!children) return null;
    return (
      <aside className="ct-trace ct-trace--trail" aria-label="Trace column" style={{ "--ct-trace-w": `${width}px` } as React.CSSProperties}>
        <div className="ct-trace__sep" role="separator" aria-orientation="vertical" aria-label="Resize Trace column" onMouseDown={onDragStart} />
        {children}
      </aside>
    );
  }

  if (collapsed) {
    return (
      // Only the pane collapses: the Trail (`children`) stays, at the column's width.
      <aside className={`ct-trace ct-trace--collapsed${children ? " ct-trace--trail" : ""}`} aria-label="Trace column"
        style={{ "--ct-trace-w": `${width}px` } as React.CSSProperties}>
        <button type="button" className="ct-trace__show" aria-label="Show Trace column" aria-expanded={false}
          title="Show Trace column" onClick={() => setCollapsed(false)}>‹</button>
        {children}
      </aside>
    );
  }

  return (
    <aside className="ct-trace" aria-label="Trace column" style={{ "--ct-trace-w": `${width}px` } as React.CSSProperties}>
      <div className="ct-trace__sep" role="separator" aria-orientation="vertical" aria-label="Resize Trace column" onMouseDown={onDragStart} />
      <div className="ct-trace__head">
        <span className="ct-trace__title">Trace</span>
        <button type="button" className="ct-trace__collapse" aria-label="Collapse Trace column" aria-expanded={true}
          title="Collapse Trace column" onClick={() => setCollapsed(true)}>›</button>
      </div>
      <div className="ct-trace__pane">
        <Suspense fallback={null}>
          <TracePane root={trace.root} target={trace.target} changed={changed} showTrail={false} onOpen={onOpen} onClose={onClose} />
        </Suspense>
      </div>
      {others.length > 0 && (
        <div className="ct-others">
          <button type="button" className="ct-others__toggle" aria-expanded={othersOpen} onClick={() => setOthersOpen((o) => !o)}>
            {othersOpen ? "▾" : "▸"} In other repositories
          </button>
          {othersOpen && others.map((repo) => {
            const f = found[repo.root];
            return (
              <div key={repo.root} className="ct-others__repo" role="group" aria-label={repo.name}>
                <div className="ct-others__name" title={repo.root}>{repo.name}</div>
                {(!f || f.kind === "loading") && <div className="ct-others__muted">Searching…</div>}
                {f?.kind === "error" && <div className="ct-others__muted" role="status">Couldn't search {repo.name}: {f.message}</div>}
                {f?.kind === "ready" && f.hits.length === 0 && <div className="ct-others__muted">No text matches.</div>}
                {f?.kind === "ready" && f.hits.length > 0 && (
                  <ul className="ct-others__rows">
                    {f.hits.map((hit, i) => (
                      <li key={i}>
                        <button type="button" className="ct-others__row" onClick={() => onOpenOther(repo.root, hit.path, hit.line)}>
                          <span className="ct-others__loc">{hit.path}:{hit.line}</span>
                          <span className="ct-others__match">text match</span>
                          <span className="ct-others__line">{hit.text}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {f?.kind === "ready" && f.truncated && (
                  <div className="ct-others__muted" role="status">Cut: showing the first {TRACE_MAX_ROWS} matches.</div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {children}
    </aside>
  );
}
