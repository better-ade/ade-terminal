import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { PANEL_TEXT_MAX_BYTES, type TextHead } from "../../lib/textHead";
import { arm, closeFollow, isNotFound, newFollow, readNotFound, readSucceeded, type Follow, type WatchState } from "../../lib/followFile";
import { useTabStore, type PreviewReveal } from "../../stores/tabStore";
import { Centered, Status } from "../viewer/shared";
import SourceTree from "./SourceTree";
import SourceSearch, { type SearchHit } from "./SourceSearch";
import type { TraceTarget } from "../../lib/trace";
import type { PickedSymbol } from "../../lib/traceAction";

// Monaco stays out of this chunk until a file is opened.
const CodeView = lazy(() => import("../viewer/CodeView"));
// Story CV2's Trace pane, and the TypeScript worker it loads, likewise.
const TracePane = lazy(() => import("../trace/TracePane"));

type Loaded = { path: string; head: TextHead } | { path: string; error: string };

const baseName = (p: string) => p.split("/").pop() || p;

/**
 * The source tab (story SV1, `.ade/context/source-tab.md`): a project's files,
 * read-only. The tree or the search results on the left; on the right, the
 * open file in the side panel's CodeView, read with the panel's bounded
 * `read_text_head` and followed live with the panel's `watch_file` rules.
 * Nothing here writes: `sv_read_only` holds it to read-only commands.
 */
export default function SourceTab({ root }: { root: string }) {
  const [path, setPath] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [deletedPath, setDeletedPath] = useState<string | null>(null);
  const [reveal, setReveal] = useState<PreviewReveal | null>(null);
  const [watch, setWatch] = useState<WatchState | null>(null);
  const [searching, setSearching] = useState(false);
  const pathRef = useRef<string | null>(null);
  pathRef.current = path;
  const requestRef = useRef(0);
  const appliedRef = useRef(0);
  const followRef = useRef<Follow | null>(null);
  const nonce = useRef(0);

  // A read is applied only if it is the newest for the file still open.
  const load = useCallback(async (p: string) => {
    const id = ++requestRef.current;
    const stillWanted = () => id > appliedRef.current && p === pathRef.current;
    const following = () => {
      const f = followRef.current;
      return f && !f.closed && f.path === p ? f : null;
    };
    try {
      const head = await invoke<TextHead>("read_text_head", { path: p, maxBytes: PANEL_TEXT_MAX_BYTES });
      if (!stillWanted()) return;
      appliedRef.current = id;
      setLoaded({ path: p, head });
      setDeletedPath((d) => (d === p ? null : d));
      const f = following();
      if (f) readSucceeded(f);
    } catch (err) {
      if (!stillWanted()) return;
      appliedRef.current = id;
      const message = String(err);
      if (isNotFound(message)) {
        // "Deleted on disk" over the last content, if there is any.
        setDeletedPath(p);
        setLoaded((prev) => (prev && prev.path === p && "head" in prev ? prev : { path: p, error: message }));
        const f = following();
        if (f) readNotFound(f);
      } else {
        setLoaded({ path: p, error: message });
      }
    }
  }, []);

  // A new file: the old one's content goes at once and its reads are dropped.
  useEffect(() => {
    appliedRef.current = ++requestRef.current;
    setLoaded(null);
    setDeletedPath(null);
    if (path) void load(path);
  }, [path, load]);

  // Follow the open file live, as the side panel does.
  useEffect(() => {
    if (!path) {
      setWatch(null);
      return;
    }
    const f = newFollow(path, setWatch, () => { void load(path); });
    followRef.current = f;
    arm(f);
    return () => {
      closeFollow(f);
      if (followRef.current === f) followRef.current = null;
    };
  }, [path, load]);

  const openFile = useCallback((p: string) => setPath(p), []);
  const openHit = useCallback((hit: SearchHit) => {
    setReveal({ path: hit.path, line: hit.line, nonce: ++nonce.current });
    setPath(hit.path);
  }, []);
  const [trace, setTrace] = useState<TraceTarget | null>(null);
  const onTrace = useCallback((s: PickedSymbol) => {
    const p = pathRef.current;
    if (p && p.startsWith(`${root}/`)) setTrace({ ...s, path: p.slice(root.length + 1) });
  }, [root]);
  const openTraced = useCallback((rel: string, line: number) => {
    const abs = `${root}/${rel}`;
    setReveal({ path: abs, line, nonce: ++nonce.current });
    setPath(abs);
  }, [root]);
  const onRevealed = useCallback((n: number) => setReveal((r) => (r && r.nonce === n ? null : r)), []);
  const openInTab = useCallback(() => {
    if (pathRef.current) useTabStore.getState().addEditorTab(pathRef.current);
  }, []);

  const current = loaded && loaded.path === path ? loaded : null;
  const pathWatch = watch && watch.path === path ? watch : null;
  const showsLive = !!pathWatch && (pathWatch.status === "live" || pathWatch.status === "stale" || pathWatch.status === "arming");
  const notLive = pathWatch && (pathWatch.status === "failed" || pathWatch.status === "off") ? pathWatch.reason ?? "" : null;
  const deleted = deletedPath !== null && deletedPath === path && !!current && "head" in current;

  return (
    <div className="source-tab">
      <div className="source-tab__side">
        <div className="source-tab__root" title={root}>{root}</div>
        <SourceSearch root={root} onActive={setSearching} onOpenHit={openHit} />
        <div className="source-tab__tree" hidden={searching}>
          <SourceTree root={root} selected={path} onOpenFile={openFile} />
        </div>
      </div>
      <div className="source-tab__main">
        <div className="source-tab__body">
          {!path && <Centered>Pick a file to read it.</Centered>}
          {path && current && "error" in current && (
            <Status>Can't open {baseName(path)}: {current.error}</Status>
          )}
          {path && current && "head" in current && (
            <>
              {deleted && <Status>Deleted on disk</Status>}
              <Suspense fallback={null}>
                <CodeView
                  path={path}
                  head={current.head}
                  reveal={reveal}
                  onRevealed={onRevealed}
                  focusOnMount={false}
                  onOpenInTab={openInTab}
                  onTrace={onTrace}
                />
              </Suspense>
            </>
          )}
        </div>
        {trace && (
          <Suspense fallback={null}>
            <TracePane root={root} target={trace} onOpen={openTraced} onClose={() => setTrace(null)} />
          </Suspense>
        )}
        {path && (
          <div className="source-tab__footer">
            <span className="source-tab__name" title={path}>{path.slice(root.length).replace(/^\//, "") || baseName(path)}</span>
            {showsLive && <span className="source-tab__live">● LIVE</span>}
            {notLive !== null && <Status inline>Not live: {notLive}</Status>}
          </div>
        )}
      </div>
    </div>
  );
}
