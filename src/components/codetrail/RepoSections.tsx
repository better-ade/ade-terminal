import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type CSSProperties, type FocusEvent, type KeyboardEvent, type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { splitPath, type ChangedFile, type Changes } from "../../lib/changes";
import type { LedgerFile, TrailFiles } from "../../lib/codeTrail";
import type { Repo } from "../../lib/relatedRepos";
import { watchRepo } from "../../lib/watchRepo";

/** A file in a repository: its root and its repository-relative path. */
export interface TrailPick {
  root: string;
  path: string;
}

/** A repository of the tree; `via` is the ACCESS.md that named it (story CT5a). */
export type TreeRepo = Repo & { via?: string | null };

/** The tab's `trail_files`, shared with Open path (one cache, one drop rule). */
export type ListFiles = (root: string) => Promise<TrailFiles | { error: string }>;

/** The explorer's saved expansion: node id -> expanded, only the nodes the user set. */
export type TreeState = Record<string, boolean>;

/** Entries shown per folder of the Files tree; the rest are "+N more". */
export const FOLDER_MAX = 2000;
/** The filter's debounce. */
export const FILTER_MS = 150;

/** Node ids of the saved state (`.ade/context/code-trail.md`, "The explorer"). */
export const nodeId = {
  repo: (root: string) => `repo\t${root}`,
  changes: (root: string) => `changes\t${root}`,
  opened: (root: string) => `opened\t${root}`,
  files: (root: string) => `files\t${root}`,
  dir: (root: string, path: string) => `dir\t${root}\t${path}`,
  /** Story HP1: a row of the hub's Projects group (the group itself is "projects"). */
  project: (root: string) => `project\t${root}`,
};

/** Story HP1: the hub's projects, listed under the session's sections. */
export interface Projects {
  /** CT5a's linked repositories, in order. */
  repos: TreeRepo[];
  /** CT5a's overflow: counted, never listed. */
  overflow: string[];
}

/** CT9: a repository's changes the session didn't make, or why they can't be listed. */
type Others = ChangedFile[] | { error: string };

const fmt = (n: number) => n.toLocaleString("en-US");
const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const byBytes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const matches = (path: string, filter: string) => !filter || path.toLowerCase().includes(filter);
const isDir = (id: string) => id.startsWith("dir\t");

interface Tree {
  /** Whether a node is expanded: the saved value, else `dflt`; a folder under the filter is open. */
  isOpen: (id: string, dflt: boolean) => boolean;
  set: (id: string, open: boolean) => void;
  /** The treeitem that takes Tab (roving tabindex). */
  focusKey: string;
  /** Lower case, debounced; "" is no filter. */
  filter: string;
  selected: TrailPick | null;
  onOpen: (pick: TrailPick) => void;
}

const TreeCtx = createContext<Tree | null>(null);
const useTree = () => useContext(TreeCtx)!;

/** One node of the tree: an `li role="treeitem"`, its row, and its group when expanded. */
function Node({ id, label, level, open, className = "", current, title, onActivate, row, children }: {
  id: string;
  label: string;
  level: number;
  /** Undefined for a leaf. */
  open?: boolean;
  className?: string;
  current?: boolean;
  title?: string;
  /** A leaf's action; an expandable node toggles. */
  onActivate?: () => void;
  row: ReactNode;
  children?: ReactNode;
}) {
  const tree = useTree();
  const expandable = open !== undefined;
  return (
    <li
      role="treeitem"
      aria-label={label}
      aria-expanded={expandable ? open : undefined}
      aria-current={current ? "true" : undefined}
      data-key={id}
      tabIndex={tree.focusKey === id ? 0 : -1}
      className={`ct-node ${className}`}
      title={title}
      onClick={(e) => {
        // Its own row (or the item itself, as the keys click it); not a child's.
        const el = e.target as Element;
        if (el !== e.currentTarget && el.closest(".ct-row")?.parentElement !== e.currentTarget) return;
        if (expandable) tree.set(id, !open);
        else onActivate?.();
      }}
    >
      <div className="ct-row" style={{ "--d": level } as CSSProperties}>
        <span className={`ct-row__chev${open ? " ct-row__chev--open" : ""}`} aria-hidden="true">{expandable ? "▶" : ""}</span>
        {row}
      </div>
      {expandable && open && <ul role="group" className="ct-group">{children}</ul>}
    </li>
  );
}

function FileRow({ root, path, label, group, level, status, added, removed, note, withDir }: {
  root: string;
  path: string;
  /** The treeitem's name (default `path`). */
  label?: string;
  /** The group's node id: a file can be listed in several groups. */
  group: string;
  level: number;
  status?: string;
  added?: number;
  removed?: number;
  note?: string;
  withDir?: boolean;
}) {
  const tree = useTree();
  const [dir, name] = splitPath(path);
  const on = tree.selected?.root === root && tree.selected.path === path;
  return (
    <Node
      id={`file\t${group}\t${path}`}
      label={label ?? path}
      level={level}
      className="ct-file"
      current={on}
      title={path}
      onActivate={() => tree.onOpen({ root, path })}
      row={<>
        <span className="ct-row__icon ct-row__icon--file" aria-hidden="true" />
        <span className={`ct-file__name${status ? ` ct-st-${status}` : ""}`}>{name}</span>
        {withDir && <span className="ct-file__dir">{dir}</span>}
        {note && <span className="ct-file__note">{note}</span>}
        {added !== undefined && (
          <span className="ct-row__meta"><span className="ct-add">+{fmt(added)}</span> <span className="ct-del">−{fmt(removed ?? 0)}</span></span>
        )}
      </>}
    />
  );
}

function Note({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <li role="none" className={`ct-tree__note ${className}`}>{children}</li>;
}

/** A folder of the Files tree. */
interface Dir {
  name: string;
  path: string;
  dirs: Dir[];
  files: string[];
}

/** `trail_files`' list as folders, each sorted by bytes: folders first, then files. */
export function buildTree(paths: readonly string[]): Dir {
  type B = { name: string; path: string; dirs: Map<string, B>; files: string[] };
  const top: B = { name: "", path: "", dirs: new Map(), files: [] };
  for (const p of paths) {
    const segs = p.split("/");
    let n = top;
    for (let i = 0; i < segs.length - 1; i++) {
      let d = n.dirs.get(segs[i]);
      if (!d) {
        d = { name: segs[i], path: n.path ? `${n.path}/${segs[i]}` : segs[i], dirs: new Map(), files: [] };
        n.dirs.set(segs[i], d);
      }
      n = d;
    }
    n.files.push(p);
  }
  const done = (b: B): Dir => ({
    name: b.name,
    path: b.path,
    dirs: [...b.dirs.values()].sort((x, y) => byBytes(x.name, y.name)).map(done),
    files: b.files.sort((x, y) => byBytes(baseName(x), baseName(y))),
  });
  return done(top);
}

/** The folders and files whose path holds `filter`; null when none does. */
function filterTree(d: Dir, filter: string): Dir | null {
  const dirs = d.dirs.map((x) => filterTree(x, filter)).filter((x): x is Dir => x !== null);
  const files = d.files.filter((p) => matches(p, filter));
  return dirs.length || files.length ? { ...d, dirs, files } : null;
}

function DirEntries({ root, dir, level, status }: { root: string; dir: Dir; level: number; status: Map<string, string> }) {
  const total = dir.dirs.length + dir.files.length;
  const dirs = dir.dirs.slice(0, FOLDER_MAX);
  const files = dir.files.slice(0, Math.max(0, FOLDER_MAX - dirs.length));
  return (
    <>
      {dirs.map((d) => <DirNode key={d.path} root={root} dir={d} level={level} status={status} />)}
      {files.map((p) => <FileRow key={p} root={root} path={p} group={nodeId.files(root)} level={level} status={status.get(p)} />)}
      {total > FOLDER_MAX && <Note>+{fmt(total - FOLDER_MAX)} more</Note>}
    </>
  );
}

function DirNode({ root, dir, level, status }: { root: string; dir: Dir; level: number; status: Map<string, string> }) {
  const tree = useTree();
  const id = nodeId.dir(root, dir.path);
  const open = tree.isOpen(id, false);
  return (
    <Node id={id} label={dir.name} level={level} open={open} className="ct-dir" title={dir.path}
      row={<><span className="ct-row__icon ct-row__icon--dir" aria-hidden="true" /><span className="ct-row__name">{dir.name}</span></>}>
      <DirEntries root={root} dir={dir} level={level + 1} status={status} />
    </Node>
  );
}

/** A two-letter badge, its colour from the name. */
function Badge({ name }: { name: string }) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return (
    <span className="ct-badge" aria-hidden="true" style={{ background: `hsl(${h % 360} 55% 65%)` }}>
      {name.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?"}
    </span>
  );
}

/**
 * One repository of the tree (story CT1's section, story CT5b's node). Its own
 * `changes_status` and watch run while it is mounted, also collapsed, so its
 * totals and `onStatus` stay current; a change in one repository refreshes only it.
 */
function RepoNode({ repo, where, edited, opened, defaultOpen, retry, listFiles, onStatus, onOthers, onRemove }: {
  repo: TreeRepo;
  /** "this folder", "this folder (hub)", "via <file>", or nothing. */
  where?: string;
  /**
   * Story CT9: the files the session edited here. Given, only they are
   * listed (a file with no diff left says so) and the rest of the changes go
   * to `onOthers`.
   */
  edited?: LedgerFile[];
  opened: TrailPick[];
  defaultOpen: boolean;
  retry: number;
  listFiles?: ListFiles;
  onStatus: (root: string, files: ChangedFile[]) => void;
  onOthers?: (root: string, others: Others) => void;
  /** Only an added repository can be removed (story CT2). */
  onRemove?: (repo: Repo) => void;
}) {
  const tree = useTree();
  const { root } = repo;
  const [files, setFiles] = useState<ChangedFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // null until the watch answers: "not live" only once it has failed.
  const [live, setLive] = useState<boolean | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;
  // Bumped by a refresh when the watch had failed: watched again.
  const [watchGen, setWatchGen] = useState(0);
  const [list, setList] = useState<TrailFiles | { error: string } | null>(null);
  const listed = useRef(false);
  const listAsk = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    let closed = false;
    setLive(null);
    const refresh = () => {
      invoke<Changes | null>("changes_status", { dir: root }).then(
        (data) => {
          if (closed) return;
          const next = data?.files ?? [];
          setFiles(next);
          setError(null);
          onStatus(root, next);
        },
        (err) => { if (!closed) setError(String(err)); },
      );
    };
    refresh();
    const stop = watchRepo(root, refresh, (on) => { if (!closed) setLive(on); });
    return () => {
      closed = true;
      stop();
    };
  }, [root, onStatus, watchGen]);

  const loadList = useCallback(() => {
    if (!listFiles) return;
    listed.current = true;
    const id = ++listAsk.current;
    void listFiles(root).then((r) => { if (alive.current && id === listAsk.current) setList(r); });
  }, [root, listFiles]);

  const repoId = nodeId.repo(root);
  const open = tree.isOpen(repoId, defaultOpen);
  const filesId = nodeId.files(root);
  const filesOpen = open && tree.isOpen(filesId, false);
  // Listed on the first expand of Files only.
  useEffect(() => {
    if (filesOpen && !listed.current) loadList();
  }, [filesOpen, loadList]);

  // A refresh: a failed watch is watched again, a loaded Files list listed again.
  const seenRetry = useRef(retry);
  useEffect(() => {
    if (retry === seenRetry.current) return;
    seenRetry.current = retry;
    if (liveRef.current === false) setWatchGen((g) => g + 1);
    if (listed.current) loadList();
  }, [retry, loadList]);

  const all = files ?? [];
  const mine = edited ? new Set(edited.map((f) => f.path)) : null;
  const others = mine ? all.filter((f) => !mine.has(f.path)) : [];
  const othersKey = others.map((f) => f.path).join("\0");
  useEffect(() => {
    if (!onOthers) return;
    if (files) onOthers(root, others);
    else if (error) onOthers(root, { error });
    // `others` is new each render; its paths say when it changed.
  }, [files, othersKey, error, root, onOthers]);
  const byPath = new Map(all.map((f) => [f.path, f]));
  const status = useMemo(() => new Map((files ?? []).map((f) => [f.path, f.status])), [files]);
  const counted: ChangedFile[] = mine ? all.filter((f) => mine.has(f.path)) : all;
  const rows: (Pick<ChangedFile, "path"> & Partial<ChangedFile>)[] = edited
    ? edited.map((f) => byPath.get(f.path) ?? { path: f.path })
    : all;
  const added = counted.reduce((n, f) => n + f.added, 0);
  const removed = counted.reduce((n, f) => n + f.removed, 0);
  const shownRows = rows.filter((f) => matches(f.path, tree.filter));
  const shownOpened = opened.filter((p) => p.root === root && matches(p.path, tree.filter));

  const fileTree = useMemo(() => (list && "files" in list ? buildTree(list.files) : null), [list]);
  const shownTree = useMemo(
    () => (fileTree && tree.filter ? filterTree(fileTree, tree.filter) : fileTree),
    [fileTree, tree.filter],
  );

  const changesId = nodeId.changes(root);
  const openedId = nodeId.opened(root);
  return (
    <Node
      id={repoId}
      label={repo.name}
      level={0}
      open={open}
      className="ct-repo"
      title={root}
      row={<>
        <Badge name={repo.name} />
        <span className="ct-repo__name">
          <span className="ct-repo__title">{repo.name}</span>
          <span className="ct-repo__sub">{repo.branch || "no branch"}{where ? ` · ${where}` : ""}</span>
        </span>
        {live === true && <span className="ct-live" role="img" aria-label="live" title="live" />}
        {live === false && <span className="ct-live ct-live--off" role="img" aria-label="not live, ↻ to retry" title="not live, ↻ to retry" />}
        {files && <span className="ct-row__meta"><span className="ct-add">+{fmt(added)}</span> <span className="ct-del">−{fmt(removed)}</span></span>}
        {onRemove && (
          <button type="button" className="ct-sec__remove" aria-label={`Remove ${repo.name}`} title={`Remove ${root} from this Code trail`} tabIndex={-1}
            onClick={(e) => { e.stopPropagation(); onRemove(repo); }}>✕</button>
        )}
      </>}
    >
      <Node id={changesId} label="Changes" level={1} open={tree.isOpen(changesId, true)} className="ct-grp"
        row={<><span className="ct-row__icon ct-row__icon--changes" aria-hidden="true" /><span className="ct-row__name">Changes<small>{files ? fmt(rows.length) : ""}</small></span></>}>
        {error && <Note>Can't list changes: {error}</Note>}
        {files && rows.length === 0 && !error && <Note>no changes</Note>}
        {rows.length > 0 && shownRows.length === 0 && <Note>no file matches</Note>}
        {shownRows.map((f) => (
          <FileRow key={f.path} root={root} path={f.path} group={changesId} level={2} withDir status={f.status} added={f.added} removed={f.removed}
            note={edited && files && !byPath.has(f.path) ? "edited, no uncommitted change" : undefined} />
        ))}
      </Node>
      {shownOpened.length > 0 && (
        <Node id={openedId} label="Opened" level={1} open={tree.isOpen(openedId, true)} className="ct-grp"
          row={<><span className="ct-row__icon ct-row__icon--opened" aria-hidden="true" /><span className="ct-row__name">Opened<small>{fmt(shownOpened.length)}</small></span></>}>
          {shownOpened.map((p) => <FileRow key={p.path} root={root} path={p.path} group={openedId} level={2} withDir />)}
        </Node>
      )}
      {listFiles && (
        <Node id={filesId} label="Files" level={1} open={filesOpen} className="ct-grp"
          row={<><span className="ct-row__icon ct-row__icon--dir" aria-hidden="true" /><span className="ct-row__name">Files<small>{list && "files" in list ? fmt(list.files.length) : ""}</small></span></>}>
          {list === null && <Note>Listing…</Note>}
          {list && "error" in list && <Note>{list.error}</Note>}
          {list && "files" in list && list.capped && <Note>list capped at 50,000</Note>}
          {list && "files" in list && !shownTree && <Note>{tree.filter ? "no file matches" : "no files"}</Note>}
          {shownTree && <DirEntries root={root} dir={shownTree} level={2} status={status} />}
        </Node>
      )}
    </Node>
  );
}

/**
 * Story HP1: a row of the hub's Projects group, collapsed by default: the
 * repository's name, branch, `via` and change count; expanded, its changed
 * files. A touched one (the session edited it, so it has a section above)
 * counts and lists only the changes that section doesn't.
 */
function ProjectNode({ repo, touched, others, live }: {
  repo: TreeRepo;
  touched: boolean;
  /** Undefined until known. */
  others: Others | undefined;
  live?: boolean | null;
}) {
  const tree = useTree();
  const id = nodeId.project(repo.root);
  const files = Array.isArray(others) ? others : null;
  const error = others && !Array.isArray(others) ? others.error : null;
  const what = touched ? "other change" : "change";
  const none = `no ${what}s`;
  const shown = (files ?? []).filter((f) => matches(f.path, tree.filter));
  return (
    <Node id={id} label={repo.name} level={1} open={tree.isOpen(id, false)} className="ct-repo ct-proj" title={repo.root}
      row={<>
        <Badge name={repo.name} />
        <span className="ct-repo__name">
          <span className="ct-repo__title">{repo.name}</span>
          <span className="ct-repo__sub">{repo.branch || "no branch"}{repo.via ? ` · via ${repo.via}` : ""}</span>
        </span>
        {touched && <span className="ct-proj__touched" title="This session edited it">touched</span>}
        {live === false && <span className="ct-live ct-live--off" role="img" aria-label="not live, ↻ to retry" title="not live, ↻ to retry" />}
        {files && <span className="ct-row__meta">{files.length ? `${fmt(files.length)} ${what}${files.length === 1 ? "" : "s"}` : none}</span>}
      </>}>
      {error && <Note>Can't list changes: {error}</Note>}
      {!others && <Note>Listing…</Note>}
      {files?.length === 0 && <Note>{none}</Note>}
      {files && files.length > 0 && shown.length === 0 && <Note>no file matches</Note>}
      {shown.map((f) => (
        <FileRow key={f.path} root={repo.root} path={f.path} group={id} level={2} withDir status={f.status} added={f.added} removed={f.removed} />
      ))}
    </Node>
  );
}

/**
 * Story HP1: an untouched project, which no section watches: its own
 * `changes_status` and watch, as a repository node's. A refresh re-watches a
 * failed watch.
 */
function WatchedProjectNode({ repo, retry, onStatus }: {
  repo: TreeRepo;
  retry: number;
  onStatus: (root: string, files: ChangedFile[]) => void;
}) {
  const { root } = repo;
  const [others, setOthers] = useState<Others | undefined>(undefined);
  const [live, setLive] = useState<boolean | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;
  const [watchGen, setWatchGen] = useState(0);
  useEffect(() => {
    let closed = false;
    setLive(null);
    const refresh = () => {
      invoke<Changes | null>("changes_status", { dir: root }).then(
        (data) => {
          if (closed) return;
          const next = data?.files ?? [];
          setOthers(next);
          onStatus(root, next);
        },
        (err) => { if (!closed) setOthers((o) => (Array.isArray(o) ? o : { error: String(err) })); },
      );
    };
    refresh();
    const stop = watchRepo(root, refresh, (on) => { if (!closed) setLive(on); });
    return () => {
      closed = true;
      stop();
    };
  }, [root, onStatus, watchGen]);
  const seenRetry = useRef(retry);
  useEffect(() => {
    if (retry === seenRetry.current) return;
    seenRetry.current = retry;
    if (liveRef.current === false) setWatchGen((g) => g + 1);
  }, [retry]);
  return <ProjectNode repo={repo} touched={false} others={others} live={live} />;
}

/**
 * The Code trail explorer (story CT5b; CT1's sections, `.ade/context/code-trail.md`):
 * one tree (WAI-ARIA tree pattern) of the repositories in order: the folder's own
 * ("this folder", or "this folder (hub)"), the "Linked repositories" heading and
 * each linked one (`via` its ACCESS.md), "not found" for a skipped checkout, "+N
 * more" for the overflow, then the added ones with a ✕ (story CT2) and the added
 * roots that no longer pass. Each repository has Changes, Opened (when not empty)
 * and Files (`trail_files`, listed on first expand). The header has Add
 * repository (`onAdd`), refresh, the filter and Collapse all.
 *
 * `own` undefined is CT9's ledger list: no heading, every repository open by
 * default. At a hub it ends in story HP1's Projects group (`projects`).
 */
export default function RepoSections({
  own, repos, hub = false, edited, othersFrom, projects, outside = 0, added = [], skipped, missing = [], overflow, opened, selected,
  onOpen, onStatus, onAdd, onRemove, onForget, listFiles, onRefresh, retry = 0, tree: saved, onTree,
}: {
  /** The folder's own repository; null: the folder has none; undefined: the ledger list. */
  own?: TreeRepo | null;
  /** The linked repositories (CT9: the ledger's), in order. */
  repos: TreeRepo[];
  /** Story CT5a: the folder is a hub. */
  hub?: boolean;
  /**
   * Story CT9: each repository's files the session edited, by root. Given,
   * the Changes list only those, and the other changes in these
   * repositories sit behind "Other changes in these repos (n)".
   */
  edited?: Record<string, LedgerFile[]>;
  /**
   * Story CT9: the roots whose other changes are listed (default all): a
   * repository only the ledger brings in is readable only for its files.
   */
  othersFrom?: string[];
  /**
   * Story HP1 (the ledger list at a hub): the hub's projects, a row each in a
   * Projects group, touched ones (in `repos`) first; their other changes are
   * listed there, not under "Other changes in these repos".
   */
  projects?: Projects;
  /** Story CT9: edited files in no repository the trail can read. */
  outside?: number;
  added?: Repo[];
  skipped: string[];
  /** Added roots that failed re-validation, each with a ✕ to forget it. */
  missing?: string[];
  overflow: string[];
  /** Files visited in this tab that aren't changed: each repository's Opened. */
  opened: TrailPick[];
  selected: TrailPick | null;
  onOpen: (pick: TrailPick) => void;
  onStatus: (root: string, files: ChangedFile[]) => void;
  onAdd?: () => void;
  onRemove?: (repo: Repo) => void;
  onForget?: (root: string) => void;
  listFiles?: ListFiles;
  /** `trail_open` again; a change of `retry` then re-watches failed roots and lists loaded Files again. */
  onRefresh?: () => void;
  retry?: number;
  tree?: TreeState;
  onTree?: (tree: TreeState) => void;
}) {
  const [others, setOthers] = useState<Record<string, Others>>({});
  const [othersOpen, setOthersOpen] = useState(false);
  const onOthers = useCallback((root: string, o: Others) => {
    setOthers((m) => ({ ...m, [root]: o }));
  }, []);
  // Story HP1: touched projects first, each part in CT5a's order.
  const touched = new Set(repos.map((r) => r.root));
  const projectRepos = projects
    ? [...projects.repos.filter((r) => touched.has(r.root)), ...projects.repos.filter((r) => !touched.has(r.root))]
    : [];
  const inProjects = new Set(projectRepos.map((r) => r.root));
  const otherRows = edited
    ? repos.flatMap((r) => {
      const o = others[r.root];
      return inProjects.has(r.root) || !Array.isArray(o) ? [] : o.map((f) => ({ root: r.root, name: r.name, file: f }));
    })
    : [];

  // The expansion: the tab's saved map, kept here too (a tab not in the store still works).
  const [state, setState] = useState<TreeState>(saved ?? {});
  const stateRef = useRef(state);
  stateRef.current = state;
  const write = useCallback((next: TreeState) => {
    stateRef.current = next;
    setState(next);
    onTree?.(next);
  }, [onTree]);

  // The filter, debounced; while it is on, folders open (and close) here only,
  // never in the saved state, so clearing it brings the expansion back.
  const [text, setText] = useState("");
  const [filter, setFilter] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setFilter(text.trim().toLowerCase()), FILTER_MS);
    return () => clearTimeout(t);
  }, [text]);
  const [transient, setTransient] = useState<TreeState>({});
  useEffect(() => { setTransient({}); }, [filter]);

  const isOpen = useCallback((id: string, dflt: boolean) => {
    if (filter && isDir(id)) return transient[id] ?? true;
    return state[id] ?? dflt;
  }, [filter, transient, state]);
  const set = useCallback((id: string, open: boolean) => {
    if (filter && isDir(id)) setTransient((m) => ({ ...m, [id]: open }));
    else write({ ...stateRef.current, [id]: open });
  }, [filter, write]);

  const allRepos: TreeRepo[] = [...(own ? [own] : []), ...repos, ...added];
  const [focusKey, setFocusKey] = useState(() => (allRepos[0] ? nodeId.repo(allRepos[0].root) : ""));
  const treeEl = useRef<HTMLUListElement>(null);
  // Roving tabindex: one treeitem takes Tab; the focused one gone (its parent
  // collapsed), the first does.
  useEffect(() => {
    const items = Array.from(treeEl.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []);
    let found = false;
    for (const el of items) {
      const on = el.dataset.key === focusKey;
      found ||= on;
      el.tabIndex = on ? 0 : -1;
    }
    if (!found && items[0]) items[0].tabIndex = 0;
  });

  const ctx = useMemo<Tree>(() => ({ isOpen, set, focusKey, filter, selected, onOpen }), [isOpen, set, focusKey, filter, selected, onOpen]);

  const collapseAll = () => {
    const next = { ...stateRef.current };
    for (const r of allRepos) next[nodeId.repo(r.root)] = false;
    for (const r of projectRepos) next[nodeId.project(r.root)] = false;
    write(next);
  };

  const onFocus = (e: FocusEvent<HTMLUListElement>) => {
    const key = (e.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]')?.dataset.key;
    if (key && key !== focusKey) setFocusKey(key);
  };

  // ↑↓ move, → expands or enters, ← collapses or goes to the parent, Enter and Space open or toggle.
  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const item = e.target as HTMLElement;
    if (item.getAttribute("role") !== "treeitem" || e.altKey || e.metaKey || e.ctrlKey) return;
    const items = Array.from(treeEl.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []);
    const at = items.indexOf(item);
    const expanded = item.getAttribute("aria-expanded");
    const focus = (el: Element | null | undefined) => {
      if (!(el instanceof HTMLElement)) return;
      setFocusKey(el.dataset.key ?? "");
      el.focus();
    };
    switch (e.key) {
      case "ArrowDown": focus(items[at + 1]); break;
      case "ArrowUp": focus(items[at - 1]); break;
      case "Home": focus(items[0]); break;
      case "End": focus(items[items.length - 1]); break;
      case "ArrowRight":
        if (expanded === "false") item.click();
        else if (expanded === "true") focus(item.querySelector(':scope > [role="group"] > [role="treeitem"]'));
        break;
      case "ArrowLeft":
        if (expanded === "true") item.click();
        else focus(item.parentElement?.closest('[role="treeitem"]'));
        break;
      case "Enter":
      case " ":
        item.click();
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const repoNode = (r: TreeRepo, where: string | undefined, dflt: boolean, extra: {
    edited?: LedgerFile[]; onOthers?: typeof onOthers; onRemove?: (repo: Repo) => void;
  } = {}) => (
    <RepoNode key={r.root} repo={r} where={where} defaultOpen={dflt} opened={opened} retry={retry} listFiles={listFiles}
      onStatus={onStatus} {...extra} />
  );
  // Roots that have held the open file in this view: they stay open by default (not saved).
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set(selected ? [selected.root] : []));
  useEffect(() => {
    if (selected && !held.has(selected.root)) setHeld((h) => new Set(h).add(selected.root));
  }, [selected, held]);
  // First open: the own repository and those that held the open file are
  // expanded (every one in the ledger list, `own` undefined).
  const dflt = (root: string) => own === undefined || root === own?.root || selected?.root === root || held.has(root);
  // Ledger list: files opened in a repository with no node here (Open path).
  const shown = new Set(allRepos.map((r) => r.root));
  const strays = own === undefined ? opened.filter((p) => !shown.has(p.root) && matches(p.path, filter)) : [];
  const via = (r: TreeRepo) => (r.via ? `via ${r.via}` : undefined);

  return (
    <div className="ct-sections">
      <div className="ct-explorer__head">
        <div className="ct-explorer__row">
          <span className="ct-explorer__title">Explorer</span>
          {onAdd && <button type="button" className="ct-add-repo" onClick={onAdd}>Add repository…</button>}
          {onRefresh && (
            <button type="button" className="ct-icon-btn" aria-label="Refresh" title="Refresh: read the ACCESS.md files again and retry failed watches" onClick={onRefresh}>↻</button>
          )}
          <button type="button" className="ct-icon-btn" aria-label="Collapse all" title="Collapse all" onClick={collapseAll}>⊟</button>
        </div>
        <input className="ct-filter" type="search" aria-label="Filter files" placeholder="Filter files" spellCheck={false}
          value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <TreeCtx.Provider value={ctx}>
        <ul role="tree" aria-label="Repositories" className="ct-tree" ref={treeEl} onKeyDown={onKeyDown} onFocus={onFocus}>
          {own && repoNode(own, hub ? "this folder (hub)" : "this folder", true)}
          {own !== undefined && repos.length > 0 && <li role="none" className="ct-tree__heading">Linked repositories</li>}
          {repos.map((r) => repoNode(r, via(r), dflt(r.root), edited ? {
            edited: edited[r.root] ?? [],
            onOthers: !othersFrom || othersFrom.includes(r.root) ? onOthers : undefined,
          } : {}))}
          {projects && (projectRepos.length > 0 || projects.overflow.length > 0) && (
            <Node id="projects" label="Projects" level={0} open={isOpen("projects", true)} className="ct-grp"
              row={<><span className="ct-row__icon ct-row__icon--dir" aria-hidden="true" /><span className="ct-row__name">Projects<small>{fmt(projectRepos.length)}</small></span></>}>
              {projectRepos.map((r) => (touched.has(r.root)
                ? <ProjectNode key={r.root} repo={r} touched others={others[r.root]} />
                : <WatchedProjectNode key={r.root} repo={r} retry={retry} onStatus={onStatus} />))}
              {projects.overflow.length > 0 && (
                <Note><span title={projects.overflow.join("\n")}>{fmt(projects.overflow.length)} more not shown</span></Note>
              )}
            </Node>
          )}
          {skipped.map((p) => <Note key={p}><span title={p}>not found: {p}</span></Note>)}
          {overflow.length > 0 && <Note><span title={overflow.join("\n")}>+{overflow.length} more</span></Note>}
          {added.map((r) => repoNode(r, undefined, dflt(r.root), { onRemove }))}
          {strays.length > 0 && (
            <Node id="opened" label="Opened" level={0} open={isOpen("opened", true)} className="ct-grp"
              row={<><span className="ct-row__icon ct-row__icon--opened" aria-hidden="true" /><span className="ct-row__name">Opened<small>{fmt(strays.length)}</small></span></>}>
              {strays.map((p) => (
                <FileRow key={`${p.root}\0${p.path}`} root={p.root} path={p.path} group={`opened\t${p.root}`} level={1} withDir
                  label={`${p.root.split(/[\\/]/).filter(Boolean).pop() ?? p.root}/${p.path}`} />
              ))}
            </Node>
          )}
          {missing.map((p) => (
            <Note key={p} className="ct-sec--missing">
              <span title={p}>not found: {p}</span>
              {onForget && <button type="button" className="ct-sec__remove" aria-label={`Remove ${p}`} title="Forget this repository" onClick={() => onForget(p)}>✕</button>}
            </Note>
          ))}
        </ul>
      </TreeCtx.Provider>
      {outside > 0 && (
        <div className="ct-sec__note">{outside === 1 ? "1 edited file" : `${fmt(outside)} edited files`} outside the repositories the trail can read</div>
      )}
      {otherRows.length > 0 && (
        <section className="ct-sec" role="region" aria-label="Other changes">
          <button type="button" className="ct-sec__toggle" aria-expanded={othersOpen} onClick={() => setOthersOpen((o) => !o)}>
            <span className="ct-sec__head">Other changes in these repos ({fmt(otherRows.length)})</span>
          </button>
          {othersOpen && (
            <div className="ct-sec__body">
              {otherRows.map(({ root, file }) => <OtherRow key={`${root}\0${file.path}`} root={root} file={file} selected={selected} onOpen={onOpen} />)}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/** A row of CT9's "Other changes" (outside the tree). */
function OtherRow({ root, file, selected, onOpen }: {
  root: string;
  file: ChangedFile;
  selected: TrailPick | null;
  onOpen: (pick: TrailPick) => void;
}) {
  const [dir, name] = splitPath(file.path);
  const on = selected?.root === root && selected.path === file.path;
  return (
    <button type="button" className="ct-file ct-file--flat" aria-current={on ? "true" : undefined} title={file.path} onClick={() => onOpen({ root, path: file.path })}>
      <span className={`ct-file__name ct-st-${file.status}`}>{name}</span>
      <span className="ct-file__dir">{dir}</span>
      <span className="ct-row__meta"><span className="ct-add">+{fmt(file.added)}</span> <span className="ct-del">−{fmt(file.removed)}</span></span>
    </button>
  );
}
