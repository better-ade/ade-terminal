import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, lazy, Suspense } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import { useDragWidth } from "../../hooks/useDragWidth";
import { SHORTCUTS, matches as isShortcut, shortcutLabel } from "../../lib/shortcuts";
import { readJson } from "../../lib/storage";
import {
  ALWAYS_EXCLUDED, CHANGES_SPLIT_KEY, CHANGES_VIEW_KEY, DIFF_MAX_LINES, LIST_MIN_PX, LIST_SPLIT_DEFAULT, SPLIT_STEP_PX, REFRESH_MS, SEARCH_DEBOUNCE_MS, SEARCH_MAX_MATCHES,
  clampListPx, createThrottle, isWatchedChange, pathMatches, queryPattern, readSplit, relativeTime, signature, splitPath,
  type ChangedFile, type Changes, type DiffReveal, type FileDiff, type SearchAnswer, type SearchMatch, type SearchOptions,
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

/** A `changes_search` answer, for the query, options and root it was asked with. */
type Found = { key: string; matches: SearchMatch[]; truncated: boolean; error?: string };

const plural = (n: number) => (n === 1 ? "1 match" : `${fmt(n)} matches`);

/** A match's line, its matches marked. */
function Marked({ text, ranges }: { text: string; ranges: [number, number][] }) {
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const [s, e] of ranges) {
    if (s < at) continue;
    if (s > at) out.push(text.slice(at, s));
    out.push(<mark key={s}>{text.slice(s, e)}</mark>);
    at = e;
  }
  if (at < text.length) out.push(text.slice(at));
  return <span className="cv-mtext">{out}</span>;
}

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

  // Story CV3: the search.
  const [query, setQuery] = useState("");
  const [opts, setOpts] = useState<SearchOptions>({ case: false, regex: false });
  const [found, setFound] = useState<Found | null>(null);
  const [active, setActive] = useState<{ key: string; i: number } | null>(null);
  const [reveal, setReveal] = useState<(DiffReveal & { path: string }) | null>(null);
  const revealSeq = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);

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

  // The search: one call per pause in typing, and again whenever the list is
  // refreshed (the watcher). The query is matched in Rust; it never reaches git.
  const repoData = load.kind === "repo" ? load.data : null;
  const searchKey = `${root}\0${query}\0${opts.case}\0${opts.regex}`;
  const badInJs = query !== "" && queryPattern(query, opts) === null;
  useEffect(() => {
    if (!root || !query || badInJs) return;
    let stale = false;
    const key = searchKey;
    const t = setTimeout(() => {
      invoke<SearchAnswer>("changes_search", { root, query, case: opts.case, regex: opts.regex }).then(
        (a) => { if (!stale) setFound({ key, matches: a.matches, truncated: a.truncated }); },
        (err) => { if (!stale) setFound({ key, matches: [], truncated: false, error: String(err) }); },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => { stale = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchKey, badInJs, repoData]);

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

  // Story CV6: the divider between the list and the diff. The list's share of the space is kept as a fraction.
  const splitRef = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState(() => readSplit(readJson<unknown>(CHANGES_SPLIT_KEY, null)));
  const [space, setSpace] = useState(0);
  const hasDiff = !!selectedFile;
  useLayoutEffect(() => {
    const el = splitRef.current;
    if (!el || !hasDiff) return;
    const measure = () => setSpace(el.getBoundingClientRect().height);
    measure();
    window.addEventListener("resize", measure);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => { window.removeEventListener("resize", measure); ro?.disconnect(); };
  }, [hasDiff]);
  const listPx = space > 0 ? Math.round(clampListPx(split * space, space)) : null;
  const saveSplit = (fraction: number) => {
    try { localStorage.setItem(CHANGES_SPLIT_KEY, JSON.stringify(fraction)); } catch { /* not remembered */ }
  };
  // The drag follows Scratchpad's: blur/visibilitychange also end it so an interrupted one doesn't stick.
  const onSplitDragStart = (e: React.MouseEvent) => {
    if (listPx === null) return;
    e.preventDefault();
    const startY = e.clientY;
    const startPx = listPx;
    const total = space;
    let fraction = split;

    const cleanup = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", cleanup);
      window.removeEventListener("blur", cleanup);
      document.removeEventListener("visibilitychange", cleanup);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      saveSplit(fraction);
    };
    const onMove = (ev: MouseEvent) => {
      fraction = clampListPx(startPx + ev.clientY - startY, total) / total;
      setSplit(fraction);
    };

    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", cleanup);
    window.addEventListener("blur", cleanup);
    document.addEventListener("visibilitychange", cleanup);
  };
  const onSplitKey = (e: React.KeyboardEvent) => {
    if (listPx === null) return;
    const to = e.key === "ArrowUp" ? listPx - SPLIT_STEP_PX
      : e.key === "ArrowDown" ? listPx + SPLIT_STEP_PX
      : e.key === "Home" ? LIST_MIN_PX
      : e.key === "End" ? space
      : null;
    if (to === null) return;
    e.preventDefault();
    const fraction = clampListPx(to, space) / space;
    setSplit(fraction);
    saveSplit(fraction);
  };
  const resetSplit = () => {
    setSplit(LIST_SPLIT_DEFAULT);
    saveSplit(LIST_SPLIT_DEFAULT);
  };

  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const shownDiff = diff && selectedFile && diff.path === selectedFile.path ? diff : null;

  const searching = query !== "";
  const answer = searching && found?.key === searchKey ? found : null;
  const invalid = badInJs || !!answer?.error?.startsWith("invalid pattern");
  const byPath = new Map<string, SearchMatch[]>();
  for (const m of answer?.error ? [] : answer?.matches ?? []) {
    const list = byPath.get(m.path);
    if (list) list.push(m);
    else byPath.set(m.path, [m]);
  }
  const shown = !searching ? sorted : invalid ? [] : sorted.filter((f) => byPath.has(f.path) || pathMatches(f.path, query, opts));
  // Every shown match, in the list's order: what Enter steps through.
  const flat = shown.flatMap((f) => byPath.get(f.path) ?? []);
  const activeIndex = active && active.key === searchKey && active.i < flat.length ? active.i : null;

  const openMatch = (m: SearchMatch, i: number) => {
    const file = files.find((x) => x.path === m.path);
    if (!file) return;
    open(file);
    setActive({ key: searchKey, i });
    setReveal({ path: m.path, side: m.side, line: m.line, column: m.column, endColumn: m.endColumn, seq: ++revealSeq.current });
  };
  const step = (dir: 1 | -1) => {
    const n = flat.length;
    if (n === 0) return;
    const i = activeIndex === null ? (dir > 0 ? 0 : n - 1) : (activeIndex + dir + n) % n;
    openMatch(flat[i], i);
  };
  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && query) {
      e.preventDefault();
      e.stopPropagation();
      setQuery("");
    } else if (e.key === "Enter") {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    }
  };
  // ⌘F with the panel focused: the search. Inside the diff, Monaco's own find.
  const onPanelKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isShortcut(e.nativeEvent, SHORTCUTS.find)) return;
    if (e.target instanceof Element && e.target.closest(".cv-diff")) return;
    e.preventDefault();
    e.stopPropagation();
    searchRef.current?.focus();
    searchRef.current?.select();
  };
  const toggle = (k: keyof SearchOptions) => setOpts((o) => ({ ...o, [k]: !o[k] }));

  return (
    <div role="complementary" aria-label="Changes" className="cv-panel" style={{ width: `${width}px` }} onKeyDown={onPanelKey}>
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

      {load.kind === "repo" && (
        <div className="cv-search">
          <input
            ref={searchRef}
            type="search"
            className="cv-search-input"
            aria-label="Search the changes"
            placeholder="Search the changes"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onSearchKey}
          />
          <button type="button" className="cv-opt" aria-label="Match case" title="Match case" aria-pressed={opts.case} onClick={() => toggle("case")}>Aa</button>
          <button type="button" className="cv-opt" aria-label="Regular expression" title="Regular expression" aria-pressed={opts.regex} onClick={() => toggle("regex")}>.*</button>
          {searching && (
            <span className="cv-search-status" role="status">
              {invalid
                ? "invalid pattern"
                : answer?.error
                  ? `Couldn't search: ${answer.error}`
                  : activeIndex !== null
                    ? `${activeIndex + 1} of ${fmt(flat.length)}`
                    : answer
                      ? plural(flat.length)
                      : ""}
            </span>
          )}
        </div>
      )}
      {answer?.truncated && !invalid && (
        <div className="cv-notice" role="status">Showing the first {fmt(SEARCH_MAX_MATCHES)} matches.</div>
      )}

      {load.kind === "noFolder" && <div className="cv-message" role="status">No folder for this pane.</div>}
      {load.kind === "loading" && <div className="cv-message" role="status">Loading…</div>}
      {load.kind === "notRepo" && <div className="cv-message" role="status">Not a git repository</div>}
      {load.kind === "error" && <div className="cv-message" role="status">Couldn't read the changes: {load.message}</div>}
      {load.kind === "repo" && files.length === 0 && (
        <div className="cv-message" role="status">No changes against HEAD.</div>
      )}

      {searching && !invalid && answer && !answer.error && shown.length === 0 && files.length > 0 && (
        <div className="cv-message" role="status">No matches.</div>
      )}

      <div className="cv-split" ref={splitRef}>
      {shown.length > 0 && (
        <ul
          className={hasDiff ? "cv-list" : "cv-list cv-list-full"}
          aria-label="Changed files"
          style={hasDiff && listPx !== null ? { height: `${listPx}px`, maxHeight: "none" } : undefined}
        >
          {shown.map((f) => {
            const [dir, name] = splitPath(f.path);
            const marked = seen[f.path] !== signature(f);
            const hits = byPath.get(f.path);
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
                  {hits && <span className="cv-count">{plural(hits.length)}</span>}
                  <span className="cv-time">{relativeTime(timeOf(f), now)}</span>
                </button>
                {hits && (
                  <ul className="cv-matches" aria-label={`Matches in ${f.path}`}>
                    {hits.map((m) => {
                      const i = flat.indexOf(m);
                      return (
                        <li key={`${m.side}${m.line}`}>
                          <button
                            type="button"
                            className="cv-match"
                            aria-current={i === activeIndex ? "true" : undefined}
                            onClick={() => openMatch(m, i)}
                          >
                            <span className="cv-side" data-side={m.side}>{m.side === "+" ? "+" : "−"}</span>
                            <span className="cv-lineno">{m.line}</span>
                            <Marked text={m.text} ranges={m.ranges} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {shown.length > 0 && hasDiff && (
        <div
          className="cv-split-divider"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the file list"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={listPx !== null ? Math.round((listPx / space) * 100) : Math.round(split * 100)}
          tabIndex={0}
          onMouseDown={onSplitDragStart}
          onDoubleClick={resetSplit}
          onKeyDown={onSplitKey}
        />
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
                  reveal={reveal && reveal.path === selectedFile.path ? reveal : null}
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
    </div>
  );
}
