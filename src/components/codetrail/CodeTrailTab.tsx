import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ChangedFile } from "../../lib/changes";
import { keepRanges, type TrailFile } from "../../lib/codeTrail";
import type { RelatedRepos } from "../../lib/relatedRepos";
import { useTabStore } from "../../stores/tabStore";
import { Centered, Status } from "../viewer/shared";
import RepoSections, { type TrailPick } from "./RepoSections";
import "./CodeTrail.css";

// Monaco stays out of this chunk until a file is opened.
const CodeView = lazy(() => import("../viewer/CodeView"));

type Loaded = { pick: TrailPick; file: TrailFile } | { pick: TrailPick; error: string };
type Mode = "changes" | "file";

/** Files visited in each tab that aren't changed, for this session only. */
const openedByTab = new Map<string, TrailPick[]>();

const same = (a: TrailPick | null, b: TrailPick | null) => !!a && !!b && a.root === b.root && a.path === b.path;
const baseName = (p: string) => p.split("/").pop() || p;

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
 */
export default function CodeTrailTab({ tabId, folder }: { tabId: string; folder: string }) {
  const [related, setRelated] = useState<RelatedRepos | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [selected, setSelected] = useState<TrailPick | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [mode, setMode] = useState<Mode>("file");
  const [opened, setOpened] = useState<TrailPick[]>(() => openedByTab.get(tabId) ?? []);
  const [changedByRoot, setChangedByRoot] = useState<Record<string, Set<string>>>({});
  const selectedRef = useRef<TrailPick | null>(null);
  selectedRef.current = selected;
  const asked = useRef(0);

  useEffect(() => {
    let alive = true;
    setRelated(null);
    setOpenError(null);
    invoke<RelatedRepos>("trail_open", { tabId, dir: folder }).then(
      (r) => { if (alive) setRelated(r); },
      (err) => { if (alive) setOpenError(String(err)); },
    );
    return () => { alive = false; };
  }, [tabId, folder]);

  const read = useCallback((pick: TrailPick) => {
    const id = ++asked.current;
    invoke<TrailFile>("trail_read", { tabId, root: pick.root, path: pick.path }).then(
      (file) => { if (id === asked.current) setLoaded({ pick, file }); },
      (err) => { if (id === asked.current) setLoaded({ pick, error: String(err) }); },
    );
  }, [tabId]);

  const open = useCallback((pick: TrailPick) => {
    setSelected(pick);
    read(pick);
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
    const sel = selectedRef.current;
    if (sel && sel.root === root) read(sel);
  }, [read]);

  const notChanged = useMemo(
    () => opened.filter((p) => !changedByRoot[p.root]?.has(p.path)),
    [opened, changedByRoot],
  );

  const repos = related ? [...(related.own ? [related.own] : []), ...related.repos] : [];
  const current = loaded && same(loaded.pick, selected) ? loaded : null;
  const file = current && "file" in current ? current.file : null;
  const foldTo = useMemo(
    () => (file && mode === "changes" ? keepRanges(file.marks, lineCount(file.text)) : null),
    [file, mode],
  );
  const openInTab = () => {
    if (selected) useTabStore.getState().addEditorTab(`${selected.root}/${selected.path}`);
  };

  return (
    <div className="ct-tab">
      <div className="ct-tab__side">
        <div className="ct-tab__folder" title={folder}>{folder}</div>
        {openError && <Status>Can't open this folder: {openError}</Status>}
        {related && repos.length === 0 && <Centered>Not a git repository and no ACCESS.md</Centered>}
        {related && repos.length > 0 && (
          <RepoSections
            repos={repos}
            skipped={related.skipped}
            overflow={related.overflow}
            opened={notChanged}
            selected={selected}
            onOpen={open}
            onStatus={onStatus}
          />
        )}
      </div>
      <div className="ct-tab__main">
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
                onOpenInTab={openInTab}
                marks={file.marks}
                foldTo={foldTo}
              />
            </Suspense>
          )}
        </div>
      </div>
    </div>
  );
}
