import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  clampListPx, DIFF_MAX_LINES, LIST_MIN_PX, LIST_SPLIT_DEFAULT, readSplit, SPLIT_STEP_PX, type ChangedFile, type FileDiff,
} from "../../lib/changes";
import {
  bestTail, isTrailSuperseded, keepRanges, parseOpenPath, readSideWidth, SIDE_WIDTH_DEFAULT, TRAIL_POP_SPLIT_KEY,
  TRAIL_SPLIT_KEY, TRAIL_WIDTH_KEY, watchSessionLedger,
  type LedgerFile, type SessionLedger, type TrailFile, type TrailFiles, type TrailRepos,
} from "../../lib/codeTrail";
import { containingRoot, type Repo } from "../../lib/relatedRepos";
import { readJson } from "../../lib/storage";
import { IS_MAC, matches, SHORTCUTS } from "../../lib/shortcuts";
import { createTextSource, createTsSource, isTsPath, type TraceSource } from "../../lib/trace";
import {
  canGoBack, canGoForward, current as currentStep, EMPTY_HISTORY, formatTrailSteps, goBack, goForward, goTo, pushStep,
  type TrailHistory,
} from "../../lib/trailHistory";
import { resolvePathLink, type PathLink } from "../../lib/trailLinks";
import { attachTrailLinks } from "./trailEditorLinks";
import { useTabStore, type PreviewReveal } from "../../stores/tabStore";
import { Centered, Status } from "../viewer/shared";
import PopupDialog from "../ui/PopupDialog";
import AgentStatusToggle from "../AgentStatusToggle";
import RepoSections, { type TrailPick, type TreeState } from "./RepoSections";
import TraceColumn, { type TraceAt } from "./TraceColumn";
import type { PickedSymbol } from "../../lib/traceAction";
import { QUOTE_MAX, type LineComment } from "../../lib/linePrompt";
import LineComments from "./LineComments";
import PromptTray from "./PromptTray";
import "./CodeTrail.css";

// Monaco stays out of this chunk until a file is opened.
const CodeView = lazy(() => import("../viewer/CodeView"));
// Story CT16: the pop-out's side by side diff, the Changes view's.
const ChangesDiff = lazy(() => import("../changes/ChangesDiff"));

type Loaded = { pick: TrailPick; file: TrailFile } | { pick: TrailPick; error: string };
type Mode = "changes" | "file";
type Choice = TrailPick & { label: string; at: At; symbol?: string; textMatch?: boolean };
type At = { line: number; col?: number } | null;

/** Files visited in each tab that aren't changed, for this session only. */
const openedByTab = new Map<string, TrailPick[]>();

const same = (a: TrailPick | null, b: TrailPick | null) => !!a && !!b && a.root === b.root && a.path === b.path;
const baseName = (p: string) => p.split("/").pop() || p;
const fmt = (n: number) => n.toLocaleString("en-US");

/** Updates the tab's saved added roots (story CT2). */
function saveAdded(tabId: string, change: (roots: string[]) => string[]) {
  const store = useTabStore.getState();
  const tab = store.tabs.find((t) => t.id === tabId);
  if (tab) store.setTrailAdded(tabId, change(tab.trailAdded ?? []));
}

function lineCount(text: string): number {
  let n = 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

/**
 * The Code trail tab (story CT1, `.ade/context/code-trail.md`): the folder's
 * repositories (`trail_open`, which registers their roots for this tab id) and
 * their changed files on the left, the picked file whole in the middle with
 * its changes against HEAD marked. Read-only.
 *
 * Story CT2 adds the Open path box (⌘P in the tab), which resolves against
 * the registered roots, and Add repository…, whose folder the backend picks.
 *
 * Story CT8: the file's open action ("Pop out") shows it in a modal dialog
 * instead of a tab; the dialog's "Open in a tab" keeps the old path.
 *
 * Story CT9 (`.ade/context/session-ledger.md`): given the tab's panes
 * (`ptyIds`), the trail lists only the files their agent sessions edited,
 * grouped by repository; the other changes sit behind "Other changes". With
 * no session (Agent status off) it falls back to the folder view.
 *
 * Story CT3: ⌘-click on a name or a path jumps; every open is a step of the
 * tab's history (← → and ⌥← ⌥→), shown as the one trail.
 *
 * Story CT4: the right column traces a name (⌥⇧H, the context menu's Trace,
 * or a ⌘-click jump) in the repository that holds its file, and holds the
 * Trail.
 *
 * Story CT10: selected lines take a comment; the pending comments make one
 * prompt, sent to the terminal (typed, never submitted) or the scratchpad.
 *
 * Story CT11: a divider between the tree and the file view, dragged, moved
 * by the arrow keys, reset by a double-click (CV6's, on either axis).
 */
export default function CodeTrailTab({
  tabId, folder, ptyIds, onRepos,
}: {
  tabId: string;
  folder: string;
  ptyIds?: number[];
  /** Story PR1: the session's repositories (the ledger's, once a session is known; else the folder's), as they change. */
  onRepos?: (repos: Repo[]) => void;
}) {
  const [related, setRelated] = useState<TrailRepos | null>(null);
  const [ledger, setLedger] = useState<SessionLedger | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [pathNote, setPathNote] = useState<string | null>(null);
  const [reveal, setReveal] = useState<PreviewReveal | null>(null);
  const box = useRef<HTMLInputElement>(null);
  // Each root's file list, fetched on the first suffix match, dropped when the
  // root's watcher reports a change. A list asked before the latest drop of
  // its root (`dropped`, a count per root) is used once but not kept.
  const fileLists = useRef(new Map<string, TrailFiles>());
  const dropped = useRef(new Map<string, number>());
  const forgetList = (root: string) => {
    fileLists.current.delete(root);
    dropped.current.set(root, (dropped.current.get(root) ?? 0) + 1);
  };
  const resolving = useRef(0);
  const nonce = useRef(0);
  const [openError, setOpenError] = useState<string | null>(null);
  const [selected, setSelected] = useState<TrailPick | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [mode, setMode] = useState<Mode>("file");
  const [opened, setOpened] = useState<TrailPick[]>(() => openedByTab.get(tabId) ?? []);
  const [changedByRoot, setChangedByRoot] = useState<Record<string, Set<string>>>({});
  // Story CT16: each root's changed files as its latest status gave them (the
  // pop-out's diff needs a file's status and old path), whether the pop-out
  // shows a changed file side by side (remembered), and the diff it shows.
  const [statusByRoot, setStatusByRoot] = useState<Record<string, ChangedFile[]>>({});
  const [popSplit, setPopSplit] = useState(() => readJson<unknown>(TRAIL_POP_SPLIT_KEY, false) === true);
  const [popDiff, setPopDiff] = useState<{ key: string; data?: FileDiff; error?: string } | null>(null);
  const selectedRef = useRef<TrailPick | null>(null);
  selectedRef.current = selected;
  const asked = useRef(0);
  const [popped, setPopped] = useState(false);
  const side = useRef<HTMLDivElement>(null);
  const wasPopped = useRef(false);
  // Story CT3: the history, the last jump's precision, and the TS project held.
  const [history, setHistory] = useState<TrailHistory>(EMPTY_HISTORY);
  const historyRef = useRef(history);
  historyRef.current = history;
  const [textMatch, setTextMatch] = useState(false);
  const [copied, setCopied] = useState(false);
  const [trace, setTrace] = useState<TraceAt | null>(null);
  const [comments, setComments] = useState<LineComment[]>([]);
  // Story CT5b: the explorer's saved expansion, and the refresh count that
  // re-watches failed roots and lists loaded Files again.
  // Read live, so a remount (folder ↔ ledger view) seeds from the current map.
  const tree: TreeState | undefined = useTabStore((s) => s.tabs.find((t) => t.id === tabId)?.trailTree);
  const onTree = useCallback((m: TreeState) => useTabStore.getState().setTrailTree(tabId, m), [tabId]);
  const [retry, setRetry] = useState(0);
  const exists = useRef(new Map<string, Promise<boolean>>());
  const ts = useRef<{ root: string; source: Promise<TraceSource>; release: () => void } | null>(null);
  useEffect(() => () => {
    ts.current?.release();
    ts.current = null;
  }, []);

  useEffect(() => {
    let alive = true;
    setRelated(null);
    setOpenError(null);
    fileLists.current.clear();
    // The roots added before, saved with the tab: the backend checks each again.
    const added = useTabStore.getState().tabs.find((t) => t.id === tabId)?.trailAdded ?? [];
    // Story CT5a: refused because a newer open for this tab registered
    // first (the Changes panel opens it too): asked again, not an error.
    let tries = 0;
    const ask = () => invoke<TrailRepos>("trail_open", { tabId, dir: folder, added }).then(
      (r) => { if (alive) setRelated(r); },
      (err) => {
        if (!alive) return;
        if (isTrailSuperseded(err) && ++tries < 3) ask();
        else setOpenError(String(err));
      },
    );
    ask();
    return () => { alive = false; };
  }, [tabId, folder]);

  // Story CT9: the panes' sessions' edits, once the trail is open (the
  // backend registers their repositories under this tab id).
  const panes = ptyIds?.join(",") ?? null;
  const isOpen = related !== null;
  // A new tab starts blank; a pane change keeps the last ledger until the
  // new watch answers, so the list doesn't blink.
  useEffect(() => { setLedger(null); }, [tabId]);
  useEffect(() => {
    if (panes === null) { setLedger(null); return; }
    if (!isOpen) return;
    return watchSessionLedger(tabId, panes ? panes.split(",").map(Number) : [], setLedger);
  }, [tabId, panes, isOpen]);

  const read = useCallback((pick: TrailPick) => {
    const id = ++asked.current;
    invoke<TrailFile>("trail_read", { tabId, root: pick.root, path: pick.path }).then(
      (file) => { if (id === asked.current) setLoaded({ pick, file }); },
      (err) => { if (id === asked.current) setLoaded({ pick, error: String(err) }); },
    );
  }, [tabId]);

  /** Opens `pick`, with its text when it was already read. */
  const open = useCallback((pick: TrailPick, file?: TrailFile) => {
    setSelected(pick);
    if (file) {
      ++asked.current;
      setLoaded({ pick, file });
    } else {
      read(pick);
    }
    setOpened((list) => {
      if (list.some((p) => same(p, pick))) return list;
      const next = [...list, pick];
      openedByTab.set(tabId, next);
      return next;
    });
  }, [read, tabId]);

  // A refresh of the open file's repository reads it again: its text and marks
  // follow the working tree.
  const onStatus = useCallback((root: string, files: ChangedFile[]) => {
    setChangedByRoot((m) => ({ ...m, [root]: new Set(files.map((f) => f.path)) }));
    setStatusByRoot((m) => ({ ...m, [root]: files }));
    // The root's file list may be stale now: here and in the backend, which
    // may hold one this tab never received.
    forgetList(root);
    for (const key of [...exists.current.keys()]) if (key.startsWith(`${root}\0`)) exists.current.delete(key);
    invoke("trail_files_drop", { tabId, root }).catch(() => {});
    const sel = selectedRef.current;
    if (sel && sel.root === root) read(sel);
  }, [read, tabId]);

  const notChanged = useMemo(
    () => opened.filter((p) => !changedByRoot[p.root]?.has(p.path)),
    [opened, changedByRoot],
  );

  const linked = related ? [...(related.own ? [related.own] : []), ...related.repos] : [];
  const added = related?.added ?? [];
  // Ledger mode: a session is known. Until the first answer, nothing is listed.
  const waiting = ptyIds !== undefined && ledger === null;
  const byLedger = ledger && ledger.sessions > 0 ? ledger : null;
  const ledgerRepos: Repo[] = byLedger ? byLedger.repos.map(({ root, name, branch }) => ({ root, name, branch })) : [];
  const edited = useMemo(() => {
    if (!byLedger) return undefined;
    const m: Record<string, LedgerFile[]> = {};
    for (const r of byLedger.repos) m[r.root] = r.files;
    return m;
  }, [byLedger]);
  const repos = byLedger
    ? [...ledgerRepos, ...[...linked, ...added].filter((r) => !ledgerRepos.some((l) => l.root === r.root))]
    : [...linked, ...added];
  const reposRef = useRef(repos);
  reposRef.current = repos;
  // Story PR1: the Pull requests view lists these. Every one is registered for the tab.
  const sessionRepos = byLedger ? ledgerRepos : related?.own ? [related.own] : [];
  const sessionKey = sessionRepos.map((r) => `${r.root}\0${r.name}\0${r.branch}`).join("\n");
  const sessionRef = useRef(sessionRepos);
  sessionRef.current = sessionRepos;
  useEffect(() => {
    onRepos?.(sessionRef.current);
  }, [sessionKey, onRepos]);

  const filesOf = useCallback(async (root: string): Promise<TrailFiles | { error: string }> => {
    const have = fileLists.current.get(root);
    if (have) return have;
    const asOf = dropped.current.get(root) ?? 0;
    try {
      const list = await invoke<TrailFiles>("trail_files", { tabId, root });
      if ((dropped.current.get(root) ?? 0) === asOf) fileLists.current.set(root, list);
      return list;
    } catch (err) {
      return { error: String(err) };
    }
  }, [tabId]);

  /** Shows `pick` at `at`, without a history step (back, forward, a trail step). */
  const show = useCallback((pick: TrailPick, at: At, file?: TrailFile) => {
    setChoices(null);
    open(pick, file);
    if (at) setReveal({ path: `${pick.root}/${pick.path}`, line: at.line, col: at.col, nonce: ++nonce.current });
  }, [open]);

  const push = useCallback((pick: TrailPick, at: At, symbol?: string) => {
    const step = { root: pick.root, path: pick.path, line: at?.line ?? 1, column: at?.col ?? 1, ...(symbol ? { symbol } : {}) };
    setHistory((h) => (historyRef.current = pushStep(h, step)));
  }, []);

  /** A jump: shown, and a step in the history. */
  const go = useCallback((pick: TrailPick, at: At, file?: TrailFile, symbol?: string, byText = false) => {
    show(pick, at, file);
    push(pick, at, symbol);
    setTextMatch(byText);
  }, [show, push]);

  /** A section's file: opened at its top, a history step. */
  const openStep = useCallback((pick: TrailPick) => {
    open(pick);
    push(pick, null);
    setTextMatch(false);
  }, [open, push]);

  // Story CT14: a click (or Enter) on a file in the tree pops it out at once.
  // Only the tree does this; trail steps, back, Open path and Trace do not.
  const popOut = useCallback((pick: TrailPick) => {
    open(pick);
    setPopped(true);
  }, [open]);
  const popOutStep = useCallback((pick: TrailPick) => {
    openStep(pick);
    setPopped(true);
  }, [openStep]);

  /** Back, forward or a trail step: moves in the history and shows that step. */
  const travel = useCallback((move: (h: TrailHistory) => TrailHistory) => {
    const next = move(historyRef.current);
    if (next === historyRef.current) return;
    historyRef.current = next;
    setHistory(next);
    const step = currentStep(next);
    if (!step) return;
    setTextMatch(false);
    show({ root: step.root, path: step.path }, { line: step.line, col: step.column });
  }, [show]);

  /**
   * Open path: absolute under a registered root, else relative from each
   * root, else the longest suffix among the roots' files. Several matches at
   * one step are a choice; none says so.
   */
  const resolve = useCallback(async (text: string) => {
    const q = parseOpenPath(text);
    if (!q) return;
    const id = ++resolving.current;
    const stale = () => id !== resolving.current;
    setChoices(null);
    setPathNote(null);
    const roots = reposRef.current;
    const label = (p: TrailPick) => `${roots.find((r) => r.root === p.root)?.name ?? p.root}/${p.path}`;
    const offer = (picks: TrailPick[], files?: TrailFile[]) => {
      if (picks.length === 1) go(picks[0], at, files?.[0]);
      else setChoices(picks.map((p) => ({ ...p, label: label(p), at })));
    };
    const at: At = q.line ? { line: q.line, col: q.col ?? undefined } : null;
    const path = q.path.replace(/\\/g, "/");
    const absolute = path.startsWith("/") || /^[A-Za-z]:\//.test(path);
    if (absolute) {
      const root = containingRoot(path, roots.map((r) => r.root));
      if (root && path.length > root.length + 1) return go({ root, path: path.slice(root.length + 1) }, at);
    } else {
      const rel = path.replace(/^(\.\/)+/, "");
      const found = await Promise.all(roots.map((r) =>
        invoke<TrailFile>("trail_read", { tabId, root: r.root, path: rel }).then((file) => ({ root: r.root, file }), () => null)));
      if (stale()) return;
      const hits = found.filter((h): h is { root: string; file: TrailFile } => h !== null);
      if (hits.length > 0) return offer(hits.map((h) => ({ root: h.root, path: rel })), hits.map((h) => h.file));
    }
    const got = await Promise.all(roots.map((r) => filesOf(r.root)));
    if (stale()) return;
    const lists = got.map((g) => ("error" in g ? { files: [], capped: false } : g));
    const failed = got.flatMap((g) => ("error" in g ? [g.error] : [])).join("; ");
    const picks = bestTail(path, roots.map((r, i) => ({ root: r.root, files: lists[i].files })));
    if (failed) setPathNote(failed);
    if (picks.length > 0) return offer(picks);
    const capped = roots.filter((_, i) => lists[i].capped).map((r) => r.name);
    setPathNote(`No file matches ${q.path}${capped.length ? ` (only the first 50,000 files of ${capped.join(", ")} were searched)` : ""}${failed ? `. ${failed}` : ""}`);
  }, [tabId, go, filesOf]);
  const resolveRef = useRef(resolve);
  resolveRef.current = resolve;

  /** Whether a root's file is there: `trail_read` asked once per tab. */
  const fileExists = useCallback((root: string, path: string) => {
    const key = `${root}\0${path}`;
    let p = exists.current.get(key);
    if (!p) {
      p = invoke<TrailFile>("trail_read", { tabId, root, path }).then(() => true, () => false);
      exists.current.set(key, p);
    }
    return p;
  }, [tabId]);

  const targetOf = useCallback((link: PathLink) => {
    const from = selectedRef.current;
    if (!from) return Promise.resolve(null);
    return resolvePathLink(link, from, reposRef.current.map((r) => r.root), fileExists);
  }, [fileExists]);

  /** The TS source for `root`: the tab holds one root's project at a time. */
  const tsSource = useCallback((root: string) => {
    if (ts.current?.root === root) return ts.current.source;
    ts.current?.release();
    let gone = false;
    let release = () => {};
    const source = import("../../lib/traceWorker").then((m) => {
      if (gone) throw new Error("The trace was closed");
      const handle = m.acquireTsProject(root);
      release = handle.release;
      return handle.project.then((p) => createTsSource(p, root));
    });
    const held = { root, source, release: () => { gone = true; release(); } };
    // A failed load is not kept: the next click tries again.
    source.catch(() => {
      if (ts.current !== held) return;
      held.release();
      ts.current = null;
    });
    ts.current = held;
    return source;
  }, []);

  /** Traces `name` at a place in `from`, in the registered repository that holds the file. */
  const traceFrom = useCallback((from: TrailPick, name: string, line: number, column: number) => {
    const abs = `${from.root}/${from.path}`;
    const root = containingRoot(abs, reposRef.current.map((r) => r.root)) ?? from.root;
    setTrace({ root, target: { name, path: abs.slice(root.length + 1), line, column } });
  }, []);

  /** ⌥⇧H or the context menu's Trace on the open file. */
  const onTrace = useCallback((sym: PickedSymbol) => {
    const from = selectedRef.current;
    if (from) traceFrom(from, sym.name, sym.line, sym.column);
  }, [traceFrom]);

  /** ⌘-click on a name: its definition (TS/JS exact, else text match); several are a choice. */
  const onName = useCallback(async (name: string, line: number, column: number) => {
    const from = selectedRef.current;
    if (!from) return;
    const id = ++resolving.current;
    setChoices(null);
    setPathNote(null);
    try {
      const source = isTsPath(from.path) ? await tsSource(from.root) : createTextSource(from.root);
      const defs = await source.definitions({ name, path: from.path, line, column });
      if (id !== resolving.current) return;
      if (defs.length === 0) return setPathNote(`No definition of ${name} found`);
      traceFrom(from, name, line, column);
      const byText = defs[0].textMatch;
      if (defs.length === 1) return go({ root: from.root, path: defs[0].path }, { line: defs[0].line }, undefined, name, byText);
      const repo = reposRef.current.find((r) => r.root === from.root)?.name ?? from.root;
      setChoices(defs.map((d) => ({
        root: from.root, path: d.path, label: `${repo}/${d.path}:${d.line}`, at: { line: d.line }, symbol: name, textMatch: byText,
      })));
    } catch (err) {
      if (id === resolving.current) setPathNote(String(err));
    }
  }, [go, tsSource, traceFrom]);

  /** ⌘-click on a path: where it resolves; a location that doesn't falls back to Open path. */
  const onPath = useCallback(async (link: PathLink) => {
    const id = ++resolving.current;
    const to = await targetOf(link);
    if (id !== resolving.current) return;
    if (to) return go({ root: to.root, path: to.path }, { line: to.line, col: to.column });
    if (link.kind === "location") return resolveRef.current(`${link.target}:${link.targetLine}${link.targetCol ? `:${link.targetCol}` : ""}`);
    setPathNote(`No file matches ${link.target}`);
  }, [go, targetOf]);

  const handlers = useRef({ onName, onPath, targetOf });
  handlers.current = { onName, onPath, targetOf };
  const links = useCallback((editor: Parameters<typeof attachTrailLinks>[0]) => attachTrailLinks(editor, {
    isMac: IS_MAC,
    onName: (name, line, column) => { void handlers.current.onName(name, line, column); },
    onPath: (link) => { void handlers.current.onPath(link); },
    resolves: (link) => handlers.current.targetOf(link).then((t) => t !== null),
  }), []);

  const onBoxKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void resolve(query);
    } else if (e.key === "Escape") {
      setChoices(null);
      setPathNote(null);
    }
  };

  // ⌘P inside the tab is Open path, not the app's palette.
  const onTabKey = (e: React.KeyboardEvent) => {
    if (!matches(e, SHORTCUTS.palette)) return;
    e.preventDefault();
    e.stopPropagation();
    box.current?.focus();
    box.current?.select();
  };

  // ⌥← ⌥→ in the tab: back and forward. Monaco would take them for word moves,
  // so they are caught on the way down; the Open path box keeps them.
  const onTabKeyCapture = (e: React.KeyboardEvent) => {
    if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    e.preventDefault();
    e.stopPropagation();
    travel(e.key === "ArrowLeft" ? goBack : goForward);
  };

  const nameOf = (root: string) => reposRef.current.find((r) => r.root === root)?.name ?? root;
  const copyTrail = () => {
    void navigator.clipboard?.writeText(formatTrailSteps(historyRef.current.steps, nameOf)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };

  const add = () => {
    setAddError(null);
    invoke<Repo | null>("trail_add_repo", { tabId }).then(
      (repo) => {
        if (!repo) return;
        setRelated((r) => (r ? { ...r, added: [...r.added, repo] } : r));
        saveAdded(tabId, (roots) => (roots.includes(repo.root) ? roots : [...roots, repo.root]));
      },
      (err) => setAddError(String(err)),
    );
  };

  // Story CT5b: the ACCESS.md files read again (trail_open with the saved
  // added roots, a superseded answer asked again as on open); then the cached
  // file lists go and the tree re-watches failed roots.
  const refreshing = useRef(0);
  const onRefresh = useCallback(() => {
    const id = ++refreshing.current;
    setAddError(null);
    const saved = useTabStore.getState().tabs.find((t) => t.id === tabId)?.trailAdded ?? [];
    let tries = 0;
    const ask = (): void => {
      invoke<TrailRepos>("trail_open", { tabId, dir: folder, added: saved }).then(
        (r) => {
          if (id !== refreshing.current) return;
          setRelated(r);
          for (const root of [...fileLists.current.keys()]) {
            forgetList(root);
            invoke("trail_files_drop", { tabId, root }).catch(() => {});
          }
          setRetry((n) => n + 1);
        },
        (err) => {
          if (id !== refreshing.current) return;
          if (isTrailSuperseded(err) && ++tries < 3) ask();
          else setAddError(`Can't refresh: ${String(err)}`);
        },
      );
    };
    ask();
  // forgetList only touches refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, folder]);

  const remove = (repo: Repo) => {
    const { root } = repo;
    invoke("trail_remove_repo", { tabId, root }).then(
      () => {
        setRelated((r) => (r ? { ...r, added: r.added.filter((a) => a.root !== root) } : r));
        saveAdded(tabId, (roots) => roots.filter((x) => x !== root));
        forgetList(root);
        setChoices(null);
        setOpened((list) => {
          const next = list.filter((p) => p.root !== root);
          openedByTab.set(tabId, next);
          return next;
        });
        if (selectedRef.current?.root === root) {
          setSelected(null);
          setLoaded(null);
        }
      },
      (err) => setAddError(String(err)),
    );
  };

  // A saved root that no longer passes: forgotten here, it was never registered.
  const forget = (root: string) => {
    setRelated((r) => (r ? { ...r, addedMissing: (r.addedMissing ?? []).filter((x) => x !== root) } : r));
    saveAdded(tabId, (roots) => roots.filter((x) => x !== root));
  };
  const current = loaded && same(loaded.pick, selected) ? loaded : null;
  const file = current && "file" in current ? current.file : null;
  const foldTo = useMemo(
    () => (file && mode === "changes" ? keepRanges(file.marks, lineCount(file.text)) : null),
    [file, mode],
  );
  // Story CT10: the comments on the open file, and the overlay that takes them.
  const shownComments = useMemo(
    () => (selected ? comments.filter((c) => c.root === selected.root && c.path === selected.path) : []),
    [comments, selected],
  );
  const fileText = file?.text;
  const overlay = useCallback((editor: Parameters<typeof attachTrailLinks>[0]) => {
    if (!selected || fileText === undefined) return null;
    const onAdd = (start: number, end: number, text: string) => {
      const lines = end - start + 1 <= QUOTE_MAX
        ? fileText.split("\n").slice(start - 1, end).map((l) => l.replace(/\r$/, ""))
        : [];
      const { root, path } = selected;
      setComments((list) => [...list, { root, path, repo: nameOf(root), start, end, lines, text }]);
    };
    return <LineComments key={`${selected.root}\0${selected.path}`} editor={editor} path={selected.path} comments={shownComments} onAdd={onAdd} />;
  // nameOf reads a ref.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, fileText, shownComments]);
  const tray = <PromptTray comments={comments} withRepo={repos.length > 1} onClear={() => setComments([])} />;
  const openInTab = () => {
    if (selected) useTabStore.getState().addEditorTab(`${selected.root}/${selected.path}`);
  };
  // Story CT8: once the dialog is gone, focus goes back to the file's row.
  useEffect(() => {
    if (popped) {
      wasPopped.current = true;
    } else if (wasPopped.current) {
      wasPopped.current = false;
      side.current?.querySelector<HTMLElement>('.ct-file[aria-current="true"]')?.focus();
    }
  }, [popped]);
  // A file that can no longer be shown (a failed read) closes the dialog. One
  // still being read (story CT14: a click pops it out first) keeps it waiting.
  const failed = current !== null && "error" in current;
  useEffect(() => {
    if (popped && failed) setPopped(false);
  }, [popped, failed]);

  // Story CT16: side by side, the pop-out shows a changed file's diff against
  // HEAD (`changes_diff`, with the file's status and old path from its
  // repository's latest `changes_status`). Each status of that repository is a
  // new list, so it reads the diff again, as it reads the file again. A file
  // with no changes pops out whole.
  const rootStatus = selected ? statusByRoot[selected.root] : undefined;
  const changedFile = useMemo(
    () => (selected && rootStatus?.find((f) => f.path === selected.path)) || null,
    [selected, rootStatus],
  );
  const popKey = selected ? `${selected.root}\0${selected.path}` : null;
  const showDiff = popped && popSplit && changedFile !== null;
  useEffect(() => {
    if (!showDiff || !selected || !changedFile) {
      setPopDiff(null);
      return;
    }
    const key = `${selected.root}\0${selected.path}`;
    let stale = false;
    const { path, oldPath, status } = changedFile;
    invoke<FileDiff>("changes_diff", { root: selected.root, path, oldPath, status }).then(
      (data) => { if (!stale) setPopDiff({ key, data }); },
      (err) => { if (!stale) setPopDiff({ key, error: String(err) }); },
    );
    return () => { stale = true; };
  }, [showDiff, selected, changedFile]);
  const shownDiff = popDiff && popDiff.key === popKey ? popDiff : null;
  const toggleSplit = () => {
    const next = !popSplit;
    setPopSplit(next);
    try { localStorage.setItem(TRAIL_POP_SPLIT_KEY, JSON.stringify(next)); } catch { /* not remembered */ }
  };

  // Story CT11: the divider between the tree and the file view. The CSS picks
  // the layout (the docked panel's container query always stacks the tab, CT17), and
  // the tab reads it back as its computed flex-direction. Stacked, the tree's
  // height is a fraction of the tab's; side by side, its width is in px. Either
  // is clamped to the space the tree shares with the file view, the file
  // view's minimum first (CV6's clampListPx): the tab less the Trace column.
  // Stacked (story CT13), less the file view's bars and prompt tray too, so the
  // minimum is the code area's.
  const tabRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const [stacked, setStacked] = useState(false);
  const [total, setTotal] = useState(0);
  const [space, setSpace] = useState(0);
  const [split, setSplit] = useState(() => readSplit(readJson<unknown>(TRAIL_SPLIT_KEY, null)));
  const [sideWidth, setSideWidth] = useState(() => readSideWidth(readJson<unknown>(TRAIL_WIDTH_KEY, null)));
  useLayoutEffect(() => {
    const el = tabRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      // Hidden (the panel shows Pull requests): the last measure stays.
      if (r.width === 0 && r.height === 0) return;
      const column = getComputedStyle(el).flexDirection.startsWith("column");
      const all = column ? r.height : r.width;
      const trace = el.querySelector(":scope > .ct-trace")?.getBoundingClientRect();
      let bars = 0;
      if (column) {
        const main = mainRef.current?.getBoundingClientRect();
        const body = mainRef.current?.querySelector(":scope > .ct-tab__body")?.getBoundingClientRect();
        if (main && body) bars = Math.max(0, main.height - body.height);
      }
      setStacked(column);
      setTotal(all);
      setSpace(Math.max(0, all - (trace ? (column ? trace.height : trace.width) : 0) - bars));
    };
    measure();
    window.addEventListener("resize", measure);
    // The tab; the file view, which a resized Trace column changes too; and the
    // code area, which a prompt tray or the file bar changes.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    if (mainRef.current) ro?.observe(mainRef.current);
    const body = mainRef.current?.querySelector(":scope > .ct-tab__body");
    if (body) ro?.observe(body);
    return () => { window.removeEventListener("resize", measure); ro?.disconnect(); };
  }, []);
  const sidePx = space > 0 ? Math.round(clampListPx(stacked ? split * total : sideWidth, space)) : null;
  // Until measured, the CSS defaults hold (300 px, or 40% stacked).
  const sideStyle = sidePx === null ? undefined
    : ({ [stacked ? "--ct-side-h" : "--ct-side-w"]: `${sidePx}px` } as React.CSSProperties);
  const sideKey = stacked ? TRAIL_SPLIT_KEY : TRAIL_WIDTH_KEY;
  /** The tree at `px`, clamped, in this layout's unit: a fraction stacked, px side by side. */
  const sideValue = (px: number) => {
    const clamped = clampListPx(px, space);
    return stacked ? clamped / total : clamped;
  };
  const setSide = (value: number) => (stacked ? setSplit(value) : setSideWidth(value));
  const saveSide = (key: string, value: number) => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not remembered */ }
  };
  // CV6's drag: blur and visibilitychange also end it, so an interrupted one doesn't stick.
  const onSideDragStart = (e: React.MouseEvent) => {
    if (sidePx === null) return;
    e.preventDefault();
    const at = (ev: { clientX: number; clientY: number }) => (stacked ? ev.clientY : ev.clientX);
    const start = at(e);
    const startPx = sidePx;
    const key = sideKey;
    const valueAt = sideValue;
    const set = setSide;
    let value = stacked ? split : sideWidth;

    const cleanup = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", cleanup);
      window.removeEventListener("blur", cleanup);
      document.removeEventListener("visibilitychange", cleanup);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      saveSide(key, value);
    };
    const onMove = (ev: MouseEvent) => {
      value = valueAt(startPx + at(ev) - start);
      set(value);
    };

    document.body.style.cursor = stacked ? "row-resize" : "col-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", cleanup);
    window.addEventListener("blur", cleanup);
    document.addEventListener("visibilitychange", cleanup);
  };
  // The arrows along the divider's axis move it; Home and End jump to the limits.
  const onSideKey = (e: React.KeyboardEvent) => {
    if (sidePx === null) return;
    const [less, more] = stacked ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
    const to = e.key === less ? sidePx - SPLIT_STEP_PX
      : e.key === more ? sidePx + SPLIT_STEP_PX
      : e.key === "Home" ? LIST_MIN_PX
      : e.key === "End" ? space
      : null;
    if (to === null) return;
    e.preventDefault();
    const value = sideValue(to);
    setSide(value);
    saveSide(sideKey, value);
  };
  const resetSide = () => {
    const value = stacked ? LIST_SPLIT_DEFAULT : SIDE_WIDTH_DEFAULT;
    setSide(value);
    saveSide(sideKey, value);
  };

  return (
    <div className="ct-tab" ref={tabRef} onKeyDown={onTabKey} onKeyDownCapture={onTabKeyCapture}>
      <div className="ct-tab__side" ref={side} style={sideStyle}>
        <div className="ct-tab__folder" title={folder}>{folder}</div>
        {openError && <Status>Can't open this folder: {openError}</Status>}
        {addError && <div className="ct-sec__note ct-add-error" role="alert">{addError}</div>}
        {related && ledger?.error && (
          <div className="ct-sec__note" role="alert">Can't list this session's edits: {ledger.error}</div>
        )}
        {related && ledger && !ledger.error && ledger.sessions === 0 && (
          <div className="ct-sec__note ct-ledger-off">
            <span>Turn on Agent status to see only this session's edits</span>
            <AgentStatusToggle cwd={folder} />
          </div>
        )}
        {related && byLedger && byLedger.repos.length === 0 && (
          <div className="ct-sec__note">This session hasn't edited a file yet.</div>
        )}
        {related && byLedger && (
          <RepoSections
            repos={ledgerRepos}
            listFiles={filesOf}
            onRefresh={onRefresh}
            retry={retry}
            tree={tree}
            onTree={onTree}
            edited={edited}
            othersFrom={[...linked, ...added].map((r) => r.root)}
            outside={byLedger.outside}
            skipped={[]}
            overflow={[]}
            opened={notChanged}
            selected={selected}
            onOpen={popOut}
            onStatus={onStatus}
          />
        )}
        {related && !waiting && !byLedger && repos.length === 0 && (
          <Centered>
            <div className="ct-empty">
              <div>Not a git repository and no ACCESS.md</div>
              <button type="button" className="ct-add-repo" onClick={add}>Add repository…</button>
            </div>
          </Centered>
        )}
        {related && !waiting && !byLedger && repos.length > 0 && (
          <RepoSections
            own={related.own ?? null}
            repos={related.repos}
            hub={related.hub ?? false}
            added={added}
            skipped={related.skipped}
            missing={related.addedMissing ?? []}
            overflow={related.overflow}
            opened={notChanged}
            selected={selected}
            onOpen={popOutStep}
            onStatus={onStatus}
            onAdd={add}
            onRemove={remove}
            onForget={forget}
            listFiles={filesOf}
            onRefresh={onRefresh}
            retry={retry}
            tree={tree}
            onTree={onTree}
          />
        )}
      </div>
      <div
        className="ct-tab__split"
        role="separator"
        aria-orientation={stacked ? "horizontal" : "vertical"}
        aria-label="Resize the file tree"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={sidePx !== null ? Math.round((sidePx / space) * 100) : undefined}
        tabIndex={0}
        onMouseDown={onSideDragStart}
        onDoubleClick={resetSide}
        onKeyDown={onSideKey}
      />
      <div className="ct-tab__main" ref={mainRef}>
        <div className="ct-tab__tools">
          <div className="ct-nav" role="group" aria-label="History">
            <button type="button" aria-label="Back" title={IS_MAC ? "Back (⌥←)" : "Back (Alt+Left)"}
              disabled={!canGoBack(history)} onClick={() => travel(goBack)}>←</button>
            <button type="button" aria-label="Forward" title={IS_MAC ? "Forward (⌥→)" : "Forward (Alt+Right)"}
              disabled={!canGoForward(history)} onClick={() => travel(goForward)}>→</button>
          </div>
          <input
            ref={box}
            className="ct-open"
            role="combobox"
            aria-label="Open path"
            aria-expanded={!!choices}
            aria-controls="ct-open-matches"
            placeholder="Open path: file, file:line, a stack-trace line"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onBoxKey}
          />
          {pathNote && <span className="ct-open__note">{pathNote}</span>}
          {choices && (
            <ul className="ct-open__choices" id="ct-open-matches" role="listbox" aria-label="Matches">
              {choices.map((c) => (
                <li key={`${c.root}\0${c.path}`} role="option" aria-selected={false} tabIndex={-1}
                  onClick={() => go({ root: c.root, path: c.path }, c.at, undefined, c.symbol, c.textMatch)}>
                  {c.label}
                </li>
              ))}
            </ul>
          )}
        </div>
        {selected && (
          <div className="ct-tab__bar">
            <span className="ct-tab__name" title={`${selected.root}/${selected.path}`}>{selected.path}</span>
            {file?.marks.deleted && <Status inline>Deleted: HEAD's text</Status>}
            {file?.truncated && <Status inline>Too large: showing the first 8 MB</Status>}
            {textMatch && <span className="ct-tab__match" title="Found by name, not by the TypeScript project">text match</span>}
            <div className="ct-tab__toggle" role="group" aria-label="Show">
              <button type="button" aria-pressed={mode === "changes"} onClick={() => setMode("changes")}>Changes only</button>
              <button type="button" aria-pressed={mode === "file"} onClick={() => setMode("file")}>File</button>
            </div>
          </div>
        )}
        <div className="ct-tab__body">
          {!selected && <Centered>Pick a file to read it whole, its changes marked.</Centered>}
          {selected && current && "error" in current && <Status>Can't open {baseName(selected.path)}: {current.error}</Status>}
          {selected && file && (
            <Suspense fallback={null}>
              <CodeView
                path={`${selected.root}/${selected.path}`}
                head={{ text: file.text, size: file.text.length, truncated: false, binary: false, lossy: false }}
                focusOnMount={false}
                onOpenInTab={() => setPopped(true)}
                openLabel="Pop out"
                marks={file.marks}
                foldTo={foldTo}
                links={links}
                onTrace={onTrace}
                reveal={reveal}
                onRevealed={(n) => setReveal((r) => (r && r.nonce === n ? null : r))}
                overlay={overlay}
              />
            </Suspense>
          )}
        </div>
        {!popped && tray}
      </div>
      <TraceColumn
        trace={trace}
        // Roots nested with the traced one either way would repeat its matches.
        others={trace ? repos.filter((r) => !containingRoot(trace.root, [r.root]) && !containingRoot(r.root, [trace.root])) : repos}
        changed={trace ? changedByRoot[trace.root] : undefined}
        onOpen={(path, line) => { if (trace) go({ root: trace.root, path }, { line }); }}
        onOpenOther={(root, path, line) => go({ root, path }, { line }, undefined, undefined, true)}
        onClose={() => setTrace(null)}
      >
        {history.steps.length > 0 && (
          <section className="ct-trail" aria-label="Trail">
            <div className="ct-trail__head">
              <span className="ct-trail__title">Trail</span>
              <button type="button" className="ct-trail__copy" onClick={copyTrail}>{copied ? "Copied" : "Copy trail"}</button>
            </div>
            <ol className="ct-trail__steps">
              {history.steps.map((step, i) => (
                <li key={i}>
                  <button type="button" aria-current={i === history.at ? "step" : undefined}
                    title={`${nameOf(step.root)}/${step.path}:${step.line}`} onClick={() => travel((h) => goTo(h, i))}>
                    {step.symbol || `${baseName(step.path)}:${step.line}`}
                  </button>
                </li>
              ))}
            </ol>
          </section>
        )}
      </TraceColumn>
      {popped && selected && file && (
        <PopupDialog
          title={<span title={`${selected.root}/${selected.path}`}>{selected.path}</span>}
          onClose={() => setPopped(false)}
          actions={
            <>
              {changedFile && (
                // The view's Changes only | File look (CodeTrail.css is pinned by CT13's test).
                <div className="ct-tab__toggle">
                  <button type="button" aria-pressed={popSplit} onClick={toggleSplit}
                    title="Its changes: HEAD on the left, the working copy on the right">Side by side</button>
                </div>
              )}
              <button type="button" className="ct-popup__tab" onClick={() => { openInTab(); setPopped(false); }}>Open in a tab</button>
            </>
          }
        >
          <div className="ct-popup__code">
            {showDiff ? (
              <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
                {shownDiff?.error && <Status>Couldn't read the diff: {shownDiff.error}</Status>}
                {shownDiff?.data?.binary && <Status>binary file changed</Status>}
                {shownDiff?.data && !shownDiff.data.binary && (
                  <>
                    {shownDiff.data.truncated && (
                      <div style={{ padding: "4px 12px", borderBottom: "1px solid var(--border)", fontSize: "11px", flexShrink: 0 }}>
                        <Status inline>Showing the first {fmt(DIFF_MAX_LINES)} lines of {fmt(shownDiff.data.lines)}.</Status>
                      </div>
                    )}
                    <div style={{ flex: 1, minHeight: 0 }}>
                      <Suspense fallback={null}>
                        <ChangesDiff
                          key={popKey}
                          path={selected.path}
                          original={shownDiff.data.original}
                          modified={shownDiff.data.modified}
                          sideBySide
                        />
                      </Suspense>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <Suspense fallback={null}>
                <CodeView
                  path={`${selected.root}/${selected.path}`}
                  head={{ text: file.text, size: file.text.length, truncated: false, binary: false, lossy: false }}
                  focusOnMount={false}
                  marks={file.marks}
                  overlay={overlay}
                />
              </Suspense>
            )}
          </div>
          {tray}
        </PopupDialog>
      )}
    </div>
  );
}
