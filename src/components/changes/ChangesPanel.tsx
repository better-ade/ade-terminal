import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, lazy, Suspense } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useDragWidth } from "../../hooks/useDragWidth";
import { SHORTCUTS, matches as isShortcut, shortcutLabel } from "../../lib/shortcuts";
import { readJson } from "../../lib/storage";
import {
  CHANGES_SPLIT_KEY, CHANGES_VIEW_KEY, DIFF_MAX_LINES, LIST_MIN_PX, LIST_SPLIT_DEFAULT, SPLIT_STEP_PX, SEARCH_DEBOUNCE_MS, SEARCH_MAX_MATCHES,
  changesScope, clampListPx, pathMatches, queryPattern, readSplit, relativeTime, setChangesScope, signature, splitPath,
  type ChangedFile, type ChangesScope, type Changes, type DiffReveal, type FileDiff, type SearchAnswer, type SearchMatch, type SearchOptions,
} from "../../lib/changes";
import { openFileFromTerminal } from "../../lib/openFile";
import { watchRepo } from "../../lib/watchRepo";
import { requestCodeTrail } from "../../lib/codeTrailOpen";
import type { TraceTarget } from "../../lib/trace";
import { useTabStore } from "../../stores/tabStore";
import AgentStatusToggle from "../AgentStatusToggle";
import { useTabLedgers } from "./useTabLedgers";
import "./ChangesPanel.css";

// Monaco's diff editor is heavy: keep it out of this module's graph.
const ChangesDiff = lazy(() => import("./ChangesDiff"));
// Story CV2's Trace pane, and the TypeScript worker it loads, likewise.
const TracePane = lazy(() => import("../trace/TracePane"));

type ViewMode = "inline" | "split";

type Load =
  | { kind: "noFolder" }
  | { kind: "loading" }
  | { kind: "notRepo" }
  | { kind: "error"; message: string }
  | { kind: "repo"; data: Changes };

type OpenDiff = { key: string; sig: string; data?: FileDiff; error?: string };

/** A match, with the repository it was found in. */
type RootedMatch = SearchMatch & { root: string };

/** A `changes_search` answer, for the query, options and roots it was asked with. */
type Found = { key: string; matches: RootedMatch[]; truncated: boolean; error?: string };

/** A listed file. `key` is its repository and path: two repositories can share a path. */
type Entry = { root: string; key: string; file: ChangedFile };

/** Story CV7: one repository the session edited in, and its listed files. */
type Group = { root: string; name: string; branch: string; entries: Entry[]; error?: string };

/** A session repository's status and watch. */
type RepoRead = { data?: Changes; error?: string; live: boolean };

const keyOf = (root: string, path: string) => `${root}\0${path}`;
const NONE: ChangedFile[] = [];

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
 *
 * Story CV7: when the active tab has an agent session (CT9's ledger), the
 * panel lists that session's edited files that have a diff, in every
 * repository they are in, under a header per repository ("This session");
 * "Whole repo" is the view above. A file another open tab's session also
 * edited is marked with that tab's name.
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
  const [reveal, setReveal] = useState<(DiffReveal & { key: string }) | null>(null);
  const revealSeq = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);

  // Story CV7: the active tab's session, and the scope it is shown in.
  const activeTabId = useTabStore((s) => s.activeTabId);
  const ledgers = useTabLedgers();
  const mine = ledgers[activeTabId]?.ledger;
  const hasSession = !!mine && !mine.error && mine.sessions > 0;
  const [, rescoped] = useState(0);
  const scope: ChangesScope = hasSession ? changesScope(activeTabId) : "repo";
  const chooseScope = (next: ChangesScope) => {
    setChangesScope(activeTabId, next);
    rescoped((n) => n + 1);
  };
  const [reads, setReads] = useState<Record<string, RepoRead>>({});

  /** A status answer for the current (or a new) repository. */
  const apply = useCallback((data: Changes) => {
    const fresh = data.root !== rootRef.current;
    rootRef.current = data.root;
    if (fresh) {
      // What was there when the panel started watching is the baseline:
      // only what changes after it is marked.
      const prefix = keyOf(data.root, "");
      for (const k of Object.keys(goneAt.current)) if (k.startsWith(prefix)) delete goneAt.current[k];
      setSeen((s) => ({ ...s, ...Object.fromEntries(data.files.map((f) => [keyOf(data.root, f.path), signature(f)])) }));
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

  // The repository's watch: one refresh per REFRESH_MS at most. Whole repo only.
  useEffect(() => {
    if (!root || scope !== "repo") return;
    let closed = false;
    const refresh = () => {
      invoke<Changes | null>("changes_status", { dir: root }).then(
        (data) => { if (!closed && data && data.root === rootRef.current) apply(data); },
        () => {},
      );
    };
    const stop = watchRepo(root, refresh, (on) => { if (!closed) setLive(on); });
    return () => {
      closed = true;
      stop();
      setLive(false);
    };
  }, [root, apply, scope]);

  // Story CV7: each repository the session edited in, read and watched while
  // "This session" shows. What a repository has when first read is the baseline.
  const rootsKey = JSON.stringify(scope === "session" && mine ? [...new Set(mine.repos.map((r) => r.root))].sort() : []);
  const repoWatches = useRef(new Map<string, () => void>());
  const baselined = useRef(new Set<string>());
  useEffect(() => {
    const want = new Set(JSON.parse(rootsKey) as string[]);
    const map = repoWatches.current;
    for (const [r, stop] of map) {
      if (want.has(r)) continue;
      stop();
      map.delete(r);
      setReads((m) => { const { [r]: _, ...rest } = m; return rest; });
    }
    for (const r of want) {
      if (map.has(r)) continue;
      let closed = false;
      const got = (data: Changes | null) => {
        if (closed) return;
        if (!data) {
          setReads((m) => ({ ...m, [r]: { error: "Not a git repository", live: m[r]?.live ?? false } }));
          return;
        }
        if (!baselined.current.has(r)) {
          baselined.current.add(r);
          setSeen((s) => {
            const next = { ...s };
            for (const f of data.files) next[keyOf(r, f.path)] ??= signature(f);
            return next;
          });
        }
        setReads((m) => ({ ...m, [r]: { data, live: m[r]?.live ?? false } }));
      };
      const refresh = () => {
        invoke<Changes | null>("changes_status", { dir: r }).then(got, (err) => {
          if (!closed) setReads((m) => ({ ...m, [r]: { error: String(err), live: m[r]?.live ?? false } }));
        });
      };
      refresh();
      const stop = watchRepo(r, refresh, (on) => {
        if (!closed) setReads((m) => ({ ...m, [r]: { ...m[r], live: on } }));
      });
      map.set(r, () => { closed = true; stop(); });
    }
  }, [rootsKey]);
  useEffect(() => () => {
    for (const stop of repoWatches.current.values()) stop();
    repoWatches.current.clear();
  }, []);

  // Relative times move on.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  const files = load.kind === "repo" ? load.data.files : NONE;
  const timeOf = (at: string, f: ChangedFile) => f.mtimeMs ?? (goneAt.current[keyOf(at, f.path)] ??= Date.now());
  const newest = (at: string) => (a: ChangedFile, b: ChangedFile) => timeOf(at, b) - timeOf(at, a) || a.path.localeCompare(b.path);
  // This session: the ledger's files that have a diff, per repository.
  const groups: Group[] = scope === "session" && mine
    ? mine.repos.map((r) => {
        const read = reads[r.root];
        const edited = new Set(r.files.map((x) => x.path));
        const listedFiles = (read?.data?.files ?? NONE).filter((f) => edited.has(f.path)).sort(newest(r.root));
        return {
          root: r.root,
          name: read?.data?.name ?? r.name,
          branch: read?.data?.branch ?? r.branch,
          error: read?.error,
          entries: listedFiles.map((f) => ({ root: r.root, key: keyOf(r.root, f.path), file: f })),
        };
      })
    : [];
  const entries: Entry[] = scope === "session"
    ? groups.flatMap((g) => g.entries)
    : root ? [...files].sort(newest(root)).map((f) => ({ root, key: keyOf(root, f.path), file: f })) : [];
  const selectedEntry = selected ? entries.find((e) => e.key === selected) ?? null : null;
  const selectedFile = selectedEntry?.file ?? null;
  const [trace, setTrace] = useState<(TraceTarget & { root: string }) | null>(null);
  const traceFiles = !trace ? NONE : scope === "repo" ? files : reads[trace.root]?.data?.files ?? NONE;
  const changedPaths = useMemo(() => new Set(traceFiles.map((f) => f.path)), [traceFiles]);
  // A trace belongs to its repository.
  useEffect(() => setTrace(null), [root, scope, activeTabId]);
  const selectedSig = selectedFile ? signature(selectedFile) : null;

  // The search: one call per repository listed, per pause in typing, and again
  // whenever the list is refreshed (the watcher). The query is matched in Rust;
  // it never reaches git. This session's search keeps the listed files' matches.
  const repoData = load.kind === "repo" ? load.data : null;
  const searchRoots = scope === "repo" ? (root ? [root] : []) : groups.filter((g) => g.entries.length > 0).map((g) => g.root);
  const searchKey = `${scope}\0${searchRoots.join("\u0001")}\0${query}\0${opts.case}\0${opts.regex}`;
  const badInJs = query !== "" && queryPattern(query, opts) === null;
  useEffect(() => {
    if (searchRoots.length === 0 || !query || badInJs) return;
    let stale = false;
    const key = searchKey;
    const roots = searchRoots;
    const t = setTimeout(() => {
      // One repository's failure doesn't hide the others' matches.
      Promise.all(roots.map((at) =>
        invoke<SearchAnswer>("changes_search", { root: at, query, case: opts.case, regex: opts.regex }).then(
          (a) => ({ at, a, error: undefined as string | undefined }),
          (err) => ({ at, a: { matches: [], truncated: false } as SearchAnswer, error: String(err) }),
        ),
      )).then((all) => {
        if (stale) return;
        const matches = all.flatMap(({ at, a }) => a.matches.map((m) => ({ ...m, root: at })));
        const failed = all.find((x) => x.error)?.error;
        const error = all.every((x) => x.error) ? failed : undefined;
        setFound({ key, matches, truncated: all.some(({ a }) => a.truncated), error });
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => { stale = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchKey, badInJs, scope === "repo" ? repoData : reads]);

  // The open file's diff, fetched again whenever the file changes. The open
  // file is in sight, so it stays seen.
  useEffect(() => {
    if (!selectedEntry || !selectedSig) return;
    const { key, root: at, file } = selectedEntry;
    setSeen((s) => (s[key] === selectedSig ? s : { ...s, [key]: selectedSig }));
    const cur = diffRef.current;
    if (cur && cur.key === key && cur.sig === selectedSig) return;
    let stale = false;
    invoke<FileDiff>("changes_diff", { root: at, path: file.path, oldPath: file.oldPath, status: file.status }).then(
      (data) => { if (!stale) setDiff({ key, sig: selectedSig, data }); },
      (err) => { if (!stale) setDiff({ key, sig: selectedSig, error: String(err) }); },
    );
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, selectedSig]);

  const open = (e: Entry) => {
    setSelected(e.key);
    setSeen((s) => ({ ...s, [e.key]: signature(e.file) }));
  };

  // Story CV7: the other open tabs' sessions, for "also edited by".
  const others = scope === "session"
    ? Object.entries(ledgers).filter(([id, t]) => id !== activeTabId && !t.ledger.error && t.ledger.sessions > 0)
    : [];
  const alsoBy = (e: Entry) => others
    .filter(([, t]) => t.ledger.repos.some((r) => r.root === e.root && r.files.some((x) => x.path === e.file.path)))
    .map(([, t]) => t.name);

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

  const added = entries.reduce((n, e) => n + e.file.added, 0);
  const removed = entries.reduce((n, e) => n + e.file.removed, 0);
  const shownDiff = diff && selectedEntry && diff.key === selectedEntry.key ? diff : null;

  const searching = query !== "";
  const answer = searching && found?.key === searchKey ? found : null;
  const invalid = badInJs || !!answer?.error?.startsWith("invalid pattern");
  const byKey = new Map<string, RootedMatch[]>();
  for (const m of answer?.error ? [] : answer?.matches ?? []) {
    const k = keyOf(m.root, m.path);
    const list = byKey.get(k);
    if (list) list.push(m);
    else byKey.set(k, [m]);
  }
  const shown = !searching ? entries : invalid ? [] : entries.filter((e) => byKey.has(e.key) || pathMatches(e.file.path, query, opts));
  // Every shown match, in the list's order: what Enter steps through.
  const flat = shown.flatMap((e) => byKey.get(e.key) ?? []);
  const activeIndex = active && active.key === searchKey && active.i < flat.length ? active.i : null;

  const openMatch = (m: RootedMatch, i: number) => {
    const key = keyOf(m.root, m.path);
    const entry = entries.find((e) => e.key === key);
    if (!entry) return;
    open(entry);
    setActive({ key: searchKey, i });
    setReveal({ key, side: m.side, line: m.line, column: m.column, endColumn: m.endColumn, seq: ++revealSeq.current });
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
  const shownLive = scope === "repo" ? live : Object.values(reads).some((r) => r.live);
  const showSearch = scope === "session" || load.kind === "repo";

  const row = (e: Entry) => {
    const f = e.file;
    const [dir, name] = splitPath(f.path);
    const marked = seen[e.key] !== signature(f);
    const hits = byKey.get(e.key);
    const also = scope === "session" ? alsoBy(e) : [];
    return (
      <li key={e.key}>
        <button
          type="button"
          className="cv-row"
          title={f.path}
          aria-current={e.key === selected ? "true" : undefined}
          onClick={() => open(e)}
        >
          <span className="cv-badge" data-status={f.status}>{f.status}</span>
          <span className="cv-path">
            <span className="cv-dir">{dir}</span>
            {name}
            {f.oldPath && <span className="cv-dir"> ← {f.oldPath}</span>}
          </span>
          {also.length > 0 && <span className="cv-also">also edited by {also.join(", ")}</span>}
          {marked && <span className="cv-unseen" aria-label="Changed since you last looked" />}
          {f.binary
            ? <span className="cv-muted">binary</span>
            : <>
                <span className="cv-add">+{fmt(f.added)}</span>
                <span className="cv-del">−{fmt(f.removed)}</span>
              </>}
          {hits && <span className="cv-count">{plural(hits.length)}</span>}
          <span className="cv-time">{relativeTime(timeOf(e.root, f), now)}</span>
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
  };
  // This session: a header per repository, then its rows.
  const sessionRows = groups.map((g) => {
    const rows = shown.filter((e) => e.root === g.root);
    if (rows.length === 0 && !g.error) return null;
    return (
      <Fragment key={g.root}>
        <li className="cv-group">
          <span role="heading" aria-level={3} className="cv-group-name">{g.name}</span>
          <span className="cv-muted">{g.branch || "no branch"}</span>
          {g.error && <span className="cv-muted">· Couldn't read it: {g.error}</span>}
        </li>
        {rows.map(row)}
      </Fragment>
    );
  });
  const hasRows = shown.length > 0 || groups.some((g) => g.error);
  const readAll = groups.every((g) => reads[g.root]?.data || reads[g.root]?.error);

  return (
    <div role="complementary" aria-label="Changes" className="cv-panel" style={{ width: `${width}px` }} onKeyDown={onPanelKey}>
      <div className="cv-resize" onMouseDown={onDragStart} />

      <div className="cv-header">
        <span className="cv-title">Changes</span>
        <span className="cv-live" data-live={shownLive} title={shownLive ? "Live: follows the working tree" : "Not watching"}>Live</span>
        <div className="cv-spacer" />
        <button type="button" className="cv-trail-btn" onClick={requestCodeTrail} title="Toggle Code trail: every repository's changes, each file whole">
          Code trail
        </button>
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

      {hasSession && (
        <div className="cv-scope">
          <div className="cv-toggle" role="group" aria-label="Scope">
            <button type="button" aria-pressed={scope === "session"} onClick={() => chooseScope("session")}>This session</button>
            <button type="button" aria-pressed={scope === "repo"} onClick={() => chooseScope("repo")}>Whole repo</button>
          </div>
        </div>
      )}
      {mine?.error && (
        <div className="cv-notice" role="alert">Can't list this session's edits: {mine.error}</div>
      )}
      {mine && !mine.error && mine.sessions === 0 && cwd && (
        <div className="cv-ledger-off">
          <span>Turn on Agent status to see only this session's edits</span>
          <AgentStatusToggle cwd={cwd} />
        </div>
      )}

      {scope === "session" && (
        <div className="cv-summary">
          <span>This session</span>
          <span className="cv-sep">·</span>
          <span>{entries.length === 1 ? "1 file" : `${fmt(entries.length)} files`}</span>
          <span className="cv-sep">·</span>
          <span className="cv-add">+{fmt(added)}</span>
          <span className="cv-del">−{fmt(removed)}</span>
          <span className="cv-sep">·</span>
          <span className="cv-muted">vs HEAD</span>
        </div>
      )}
      {scope === "repo" && load.kind === "repo" && (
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

      {showSearch && (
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

      {scope === "repo" && <>
        {load.kind === "noFolder" && <div className="cv-message" role="status">No folder for this pane.</div>}
        {load.kind === "loading" && <div className="cv-message" role="status">Loading…</div>}
        {load.kind === "notRepo" && <div className="cv-message" role="status">Not a git repository</div>}
        {load.kind === "error" && <div className="cv-message" role="status">Couldn't read the changes: {load.message}</div>}
        {load.kind === "repo" && files.length === 0 && (
          <div className="cv-message" role="status">No changes against HEAD.</div>
        )}
      </>}
      {scope === "session" && mine && mine.repos.length === 0 && (
        <div className="cv-message" role="status">This session hasn't edited a file yet.</div>
      )}
      {scope === "session" && mine && mine.repos.length > 0 && readAll && entries.length === 0 && !groups.some((g) => g.error) && (
        <div className="cv-message" role="status">None of this session's edits differs from HEAD.</div>
      )}

      {searching && !invalid && answer && !answer.error && shown.length === 0 && entries.length > 0 && (
        <div className="cv-message" role="status">No matches.</div>
      )}

      <div className="cv-split" ref={splitRef}>
      {hasRows && (
        <ul
          className={hasDiff ? "cv-list" : "cv-list cv-list-full"}
          aria-label="Changed files"
          style={hasDiff && listPx !== null ? { height: `${listPx}px`, maxHeight: "none" } : undefined}
        >
          {scope === "session" ? sessionRows : shown.map(row)}
        </ul>
      )}
      {hasRows && hasDiff && (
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
                  key={selectedEntry?.key}
                  path={selectedFile.path}
                  original={shownDiff.data.original}
                  modified={shownDiff.data.modified}
                  sideBySide={view === "split"}
                  onTrace={(s) => selectedEntry && setTrace({ ...s, path: selectedFile.path, root: selectedEntry.root })}
                  reveal={reveal && reveal.key === selectedEntry?.key ? reveal : null}
                />
              </Suspense>
            </div>
          </>
        )}
        {entries.length > 0 && !selectedFile && (
          <div className="cv-message">Click a file to see its diff against HEAD.</div>
        )}
        {trace && (
          <Suspense fallback={null}>
            <TracePane
              root={trace.root}
              target={trace}
              changed={changedPaths}
              onOpen={(path, line) => openFileFromTerminal(`${trace.root}/${path}`, { line })}
              onClose={() => setTrace(null)}
            />
          </Suspense>
        )}
      </div>
      </div>
    </div>
  );
}
