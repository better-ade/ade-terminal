import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ChangedFile } from "../../lib/changes";
import {
  bestTail, keepRanges, parseOpenPath, watchSessionLedger,
  type LedgerFile, type SessionLedger, type TrailFile, type TrailFiles, type TrailRepos,
} from "../../lib/codeTrail";
import { containingRoot, type Repo } from "../../lib/relatedRepos";
import { matches, SHORTCUTS } from "../../lib/shortcuts";
import { useTabStore, type PreviewReveal } from "../../stores/tabStore";
import { Centered, Status } from "../viewer/shared";
import PopupDialog from "../ui/PopupDialog";
import AgentStatusToggle from "../AgentStatusToggle";
import RepoSections, { type TrailPick } from "./RepoSections";
import "./CodeTrail.css";

// Monaco stays out of this chunk until a file is opened.
const CodeView = lazy(() => import("../viewer/CodeView"));

type Loaded = { pick: TrailPick; file: TrailFile } | { pick: TrailPick; error: string };
type Mode = "changes" | "file";
type Choice = TrailPick & { label: string; at: At };
type At = { line: number; col?: number } | null;

/** Files visited in each tab that aren't changed, for this session only. */
const openedByTab = new Map<string, TrailPick[]>();

const same = (a: TrailPick | null, b: TrailPick | null) => !!a && !!b && a.root === b.root && a.path === b.path;
const baseName = (p: string) => p.split("/").pop() || p;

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
 */
export default function CodeTrailTab({ tabId, folder, ptyIds }: { tabId: string; folder: string; ptyIds?: number[] }) {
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
  const selectedRef = useRef<TrailPick | null>(null);
  selectedRef.current = selected;
  const asked = useRef(0);
  const [popped, setPopped] = useState(false);
  const side = useRef<HTMLDivElement>(null);
  const wasPopped = useRef(false);

  useEffect(() => {
    let alive = true;
    setRelated(null);
    setOpenError(null);
    fileLists.current.clear();
    // The roots added before, saved with the tab: the backend checks each again.
    const added = useTabStore.getState().tabs.find((t) => t.id === tabId)?.trailAdded ?? [];
    invoke<TrailRepos>("trail_open", { tabId, dir: folder, added }).then(
      (r) => { if (alive) setRelated(r); },
      (err) => { if (alive) setOpenError(String(err)); },
    );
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
    // The root's file list may be stale now: here and in the backend, which
    // may hold one this tab never received.
    forgetList(root);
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

  const go = useCallback((pick: TrailPick, at: At, file?: TrailFile) => {
    setChoices(null);
    open(pick, file);
    if (at) setReveal({ path: `${pick.root}/${pick.path}`, line: at.line, col: at.col, nonce: ++nonce.current });
  }, [open]);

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
    setRelated((r) => (r ? { ...r, addedMissing: r.addedMissing.filter((x) => x !== root) } : r));
    saveAdded(tabId, (roots) => roots.filter((x) => x !== root));
  };
  const current = loaded && same(loaded.pick, selected) ? loaded : null;
  const file = current && "file" in current ? current.file : null;
  const foldTo = useMemo(
    () => (file && mode === "changes" ? keepRanges(file.marks, lineCount(file.text)) : null),
    [file, mode],
  );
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
  // A file that can no longer be shown (a failed re-read) closes the dialog.
  useEffect(() => {
    if (popped && !file) setPopped(false);
  }, [popped, file]);

  return (
    <div className="ct-tab" onKeyDown={onTabKey}>
      <div className="ct-tab__side" ref={side}>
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
            edited={edited}
            othersFrom={[...linked, ...added].map((r) => r.root)}
            outside={byLedger.outside}
            skipped={[]}
            overflow={[]}
            opened={notChanged}
            selected={selected}
            onOpen={open}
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
            repos={linked}
            added={added}
            skipped={related.skipped}
            missing={related.addedMissing}
            overflow={related.overflow}
            opened={notChanged}
            selected={selected}
            onOpen={open}
            onStatus={onStatus}
            onAdd={add}
            onRemove={remove}
            onForget={forget}
          />
        )}
      </div>
      <div className="ct-tab__main">
        <div className="ct-tab__tools">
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
                  onClick={() => go({ root: c.root, path: c.path }, c.at)}>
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
                reveal={reveal}
                onRevealed={(n) => setReveal((r) => (r && r.nonce === n ? null : r))}
              />
            </Suspense>
          )}
        </div>
      </div>
      {popped && selected && file && (
        <PopupDialog
          title={<span title={`${selected.root}/${selected.path}`}>{selected.path}</span>}
          onClose={() => setPopped(false)}
          actions={
            <button type="button" className="ct-popup__tab" onClick={() => { openInTab(); setPopped(false); }}>Open in a tab</button>
          }
        >
          <Suspense fallback={null}>
            <CodeView
              path={`${selected.root}/${selected.path}`}
              head={{ text: file.text, size: file.text.length, truncated: false, binary: false, lossy: false }}
              focusOnMount={false}
              marks={file.marks}
            />
          </Suspense>
        </PopupDialog>
      )}
    </div>
  );
}
