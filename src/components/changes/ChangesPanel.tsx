import { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import { useDragWidth } from "../../hooks/useDragWidth";
import { shortcutLabel } from "../../lib/shortcuts";
import { readJson } from "../../lib/storage";
import {
  ALWAYS_EXCLUDED, CHANGES_VIEW_KEY, DIFF_MAX_LINES, REFRESH_MS,
  createThrottle, isWatchedChange, relativeTime, signature, splitPath,
  type ChangedFile, type Changes, type FileDiff,
} from "../../lib/changes";
import { openFileFromTerminal } from "../../lib/openFile";
import type { TraceTarget } from "../../lib/trace";
import "./ChangesPanel.css";

// Monaco's diff editor is heavy: keep it out of this module's graph.
const ChangesDiff = lazy(() => import("./ChangesDiff"));
// Story CV2's Trace pane, and the TypeScript worker it loads, likewise.
const TracePane = lazy(() => import("../trace/TracePane"));

/** What `watch_directory` sends; only the path matters here. */
interface WatchEvent {
  type: "changed" | "created" | "removed" | "error";
  path?: string;
}

type ViewMode = "inline" | "split";

type Load =
  | { kind: "noFolder" }
  | { kind: "loading" }
  | { kind: "notRepo" }
  | { kind: "error"; message: string }
  | { kind: "repo"; data: Changes };

type OpenDiff = { path: string; sig: string; data?: FileDiff; error?: string };

interface ChangesPanelProps {
  /** The active pane's folder; the panel shows the repository it is in. */
  cwd: string | null;
  onClose: () => void;
}

const fmt = (n: number) => n.toLocaleString("en-US");

/**
 * The Changes panel (story CV1): the active pane's repository, its changed
 * files newest first, live, and the clicked file's diff against HEAD. It only
 * reads: `changes_status`, `changes_ignored`, `changes_diff` and the watch.
 */
export default function ChangesPanel({ cwd, onClose }: ChangesPanelProps) {
  const { width, onDragStart } = useDragWidth(360, 1100, 640);
  const [load, setLoad] = useState<Load>(cwd ? { kind: "loading" } : { kind: "noFolder" });
  const [root, setRoot] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  // path -> the signature it had when last looked at.
  const [seen, setSeen] = useState<Record<string, string>>({});
  const [diff, setDiff] = useState<OpenDiff | null>(null);
  const [view, setView] = useState<ViewMode>(() => (readJson<string>(CHANGES_VIEW_KEY, "inline") === "split" ? "split" : "inline"));
  const [now, setNow] = useState(() => Date.now());

  const rootRef = useRef<string | null>(null);
  // When a deleted file (no mtime) was first seen deleted, for its time.
  const goneAt = useRef<Record<string, number>>({});
  const diffRef = useRef<OpenDiff | null>(null);
  diffRef.current = diff;

  /** A status answer for the current (or a new) repository. */
  const apply = useCallback((data: Changes) => {
    const fresh = data.root !== rootRef.current;
    rootRef.current = data.root;
    if (fresh) {
      // What was there when the panel started watching is the baseline:
      // only what changes after it is marked.
      goneAt.current = {};
      setSeen(Object.fromEntries(data.files.map((f) => [f.path, signature(f)])));
      setSelected(null);
      setDiff(null);
    }
    setRoot(data.root);
    setLoad({ kind: "repo", data });
  }, []);

  // The active pane's folder: which repository, if any.
  useEffect(() => {
    if (!cwd) {
      rootRef.current = null;
      setRoot(null);
      setLoad({ kind: "noFolder" });
      return;
    }
    let stale = false;
    invoke<Changes | null>("changes_status", { dir: cwd }).then(
      (data) => {
        if (stale) return;
        if (!data) {
          rootRef.current = null;
          setRoot(null);
          setLoad({ kind: "notRepo" });
        } else {
          apply(data);
        }
      },
      (err) => {
        if (stale) return;
        rootRef.current = null;
        setRoot(null);
        setLoad({ kind: "error", message: String(err) });
      },
    );
    return () => { stale = true; };
  }, [cwd, apply]);

  // The repository's watch: one refresh per REFRESH_MS at most.
  useEffect(() => {
    if (!root) return;
    let closed = false;
    let id: number | null = null;
    const refresh = () => {
      invoke<Changes | null>("changes_status", { dir: root }).then(
        (data) => { if (!closed && data && data.root === rootRef.current) apply(data); },
        () => {},
      );
    };
    const throttle = createThrottle(refresh, REFRESH_MS);
    invoke<string[]>("changes_ignored", { root })
      .catch(() => [] as string[])
      .then((ignored) => {
        if (closed) return;
        const channel = new Channel<WatchEvent>();
        channel.onmessage = (event) => {
          if (closed) return;
          if (event.type === "error") setLive(false);
          else if (isWatchedChange(root, event.path, ignored)) throttle.poke();
        };
        return invoke<number>("watch_directory", {
          dir: root,
          extensions: [],
          withContent: false,
          exclude: [...ALWAYS_EXCLUDED, ...ignored],
          onEvent: channel,
        }).then((watchId) => {
          if (closed) {
            invoke("unwatch_directory", { id: watchId }).catch(() => {});
            return;
          }
          id = watchId;
          setLive(true);
          // A change between the status and the watch is seen only by asking again.
          throttle.poke();
        });
      })
      .catch(() => { if (!closed) setLive(false); });
    return () => {
      closed = true;
      throttle.cancel();
      if (id !== null) invoke("unwatch_directory", { id }).catch(() => {});
      setLive(false);
    };
  }, [root, apply]);

  // Relative times move on.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  const files = load.kind === "repo" ? load.data.files : [];
  const timeOf = (f: ChangedFile) => f.mtimeMs ?? (goneAt.current[f.path] ??= Date.now());
  const sorted = [...files].sort((a, b) => timeOf(b) - timeOf(a) || a.path.localeCompare(b.path));
  const selectedFile = selected ? files.find((f) => f.path === selected) ?? null : null;
  const [trace, setTrace] = useState<TraceTarget | null>(null);
  const changedPaths = useMemo(() => new Set(files.map((f) => f.path)), [files]);
  // A trace belongs to its repository.
  useEffect(() => setTrace(null), [root]);
  const selectedSig = selectedFile ? signature(selectedFile) : null;

  // The open file's diff, fetched again whenever the file changes. The open
  // file is in sight, so it stays seen.
  useEffect(() => {
    if (!root || !selectedFile || !selectedSig) return;
    const path = selectedFile.path;
    setSeen((s) => (s[path] === selectedSig ? s : { ...s, [path]: selectedSig }));
    const cur = diffRef.current;
    if (cur && cur.path === path && cur.sig === selectedSig) return;
    let stale = false;
    invoke<FileDiff>("changes_diff", { root, path, oldPath: selectedFile.oldPath, status: selectedFile.status }).then(
      (data) => { if (!stale) setDiff({ path, sig: selectedSig, data }); },
      (err) => { if (!stale) setDiff({ path, sig: selectedSig, error: String(err) }); },
    );
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, selected, selectedSig]);

  const open = (f: ChangedFile) => {
    setSelected(f.path);
    setSeen((s) => ({ ...s, [f.path]: signature(f) }));
  };

  const chooseView = (v: ViewMode) => {
    setView(v);
    try { localStorage.setItem(CHANGES_VIEW_KEY, JSON.stringify(v)); } catch { /* not remembered */ }
  };

  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const shownDiff = diff && selectedFile && diff.path === selectedFile.path ? diff : null;

  return (
    <div role="complementary" aria-label="Changes" className="cv-panel" style={{ width: `${width}px` }}>
      <div className="cv-resize" onMouseDown={onDragStart} />

      <div className="cv-header">
        <span className="cv-title">Changes</span>
        <span className="cv-live" data-live={live} title={live ? "Live: follows the working tree" : "Not watching"}>Live</span>
        <div className="cv-spacer" />
        <div className="cv-toggle" role="group" aria-label="Diff layout">
          <button type="button" aria-pressed={view === "inline"} onClick={() => chooseView("inline")}>Inline</button>
          <button type="button" aria-pressed={view === "split"} onClick={() => chooseView("split")}>Side by side</button>
        </div>
        <button
          type="button"
          className="cv-icon-btn"
          onClick={onClose}
          title={`Close changes (${shortcutLabel("changes")})`}
          aria-label="Close changes"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M4 4L12 12M12 4L4 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      {load.kind === "repo" && (
        <div className="cv-summary">
          <span>{load.data.name}</span>
          <span className="cv-sep">·</span>
          <span>{load.data.branch || "no branch"}</span>
          <span className="cv-sep">·</span>
          <span>{files.length === 1 ? "1 file" : `${fmt(files.length)} files`}</span>
          <span className="cv-sep">·</span>
          <span className="cv-add">+{fmt(added)}</span>
          <span className="cv-del">−{fmt(removed)}</span>
          <span className="cv-sep">·</span>
          <span className="cv-muted">vs HEAD</span>
        </div>
      )}

      {load.kind === "noFolder" && <div className="cv-message" role="status">No folder for this pane.</div>}
      {load.kind === "loading" && <div className="cv-message" role="status">Loading…</div>}
      {load.kind === "notRepo" && <div className="cv-message" role="status">Not a git repository</div>}
      {load.kind === "error" && <div className="cv-message" role="status">Couldn't read the changes: {load.message}</div>}
      {load.kind === "repo" && files.length === 0 && (
        <div className="cv-message" role="status">No changes against HEAD.</div>
      )}

      {sorted.length > 0 && (
        <ul className="cv-list" aria-label="Changed files">
          {sorted.map((f) => {
            const [dir, name] = splitPath(f.path);
            const marked = seen[f.path] !== signature(f);
            return (
              <li key={f.path}>
                <button
                  type="button"
                  className="cv-row"
                  title={f.path}
                  aria-current={f.path === selected ? "true" : undefined}
                  onClick={() => open(f)}
                >
                  <span className="cv-badge" data-status={f.status}>{f.status}</span>
                  <span className="cv-path">
                    <span className="cv-dir">{dir}</span>
                    {name}
                    {f.oldPath && <span className="cv-dir"> ← {f.oldPath}</span>}
                  </span>
                  {marked && <span className="cv-unseen" aria-label="Changed since you last looked" />}
                  {f.binary
                    ? <span className="cv-muted">binary</span>
                    : <>
                        <span className="cv-add">+{fmt(f.added)}</span>
                        <span className="cv-del">−{fmt(f.removed)}</span>
                      </>}
                  <span className="cv-time">{relativeTime(timeOf(f), now)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {selectedFile && (
        <div className="cv-pathbar">
          <span className="cv-pathbar-path">{selectedFile.path}</span>
          <span className="cv-readonly">read-only</span>
        </div>
      )}

      {/* The diff takes the space; story CV2's Trace pane goes under .cv-diff. */}
      <div className="cv-body">
        {selectedFile && shownDiff?.error && (
          <div className="cv-message" role="status">Couldn't read the diff: {shownDiff.error}</div>
        )}
        {selectedFile && shownDiff?.data?.binary && (
          <div className="cv-message" role="status">binary file changed</div>
        )}
        {selectedFile && shownDiff?.data && !shownDiff.data.binary && (
          <>
            {shownDiff.data.truncated && (
              <div className="cv-notice" role="status">
                Showing the first {fmt(DIFF_MAX_LINES)} lines of {fmt(shownDiff.data.lines)}.
              </div>
            )}
            <div className="cv-diff">
              <Suspense fallback={<div className="cv-message">Loading the diff…</div>}>
                <ChangesDiff
                  key={selectedFile.path}
                  path={selectedFile.path}
                  original={shownDiff.data.original}
                  modified={shownDiff.data.modified}
                  sideBySide={view === "split"}
                  onTrace={(s) => setTrace({ ...s, path: selectedFile.path })}
                />
              </Suspense>
            </div>
          </>
        )}
        {load.kind === "repo" && files.length > 0 && !selectedFile && (
          <div className="cv-message">Click a file to see its diff against HEAD.</div>
        )}
        {root && trace && (
          <Suspense fallback={null}>
            <TracePane
              root={root}
              target={trace}
              changed={changedPaths}
              onOpen={(path, line) => openFileFromTerminal(`${root}/${path}`, { line })}
              onClose={() => setTrace(null)}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}
