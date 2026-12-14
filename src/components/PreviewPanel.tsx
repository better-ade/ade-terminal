import { useState, useEffect, useRef, useCallback, lazy, Suspense } from "react";
import { shortcutLabel } from "../lib/shortcuts";
import { useDragWidth } from "../hooks/useDragWidth";
import { invoke } from "@tauri-apps/api/core";
import { arm, closeFollow, isNotFound, newFollow, readNotFound, readSucceeded, type Follow, type WatchState } from "../lib/followFile";
import MarkdownView from "./viewer/MarkdownView";
import BinaryView from "./viewer/BinaryView";
import { Status } from "./viewer/shared";
import { isBinaryKind, viewerKind, type ViewerKind } from "../lib/viewerKind";
import { PANEL_TEXT_MAX_BYTES, type TextHead } from "../lib/textHead";
import { useTabStore } from "../stores/tabStore";
import type { editor as monacoEditor } from "monaco-editor";
import PopupDialog from "./ui/PopupDialog";
import { carriedLive, clearCarriedLive, dockPreview, popOutPreview, registerShownPreview, type Handover } from "../lib/previewPopOut";
import { revealLabel, revealPath } from "../lib/reveal";

// Monaco is heavy and throws on import under jsdom: keep it out of this
// module's static graph (and chunk), loaded only when a text file is shown.
const CodeView = lazy(() => import("./viewer/CodeView"));

/**
 * The panel's kinds. Story CT21: "none" (.ppt, .doc…) is the Code trail
 * pop-out's; here those files show as before, through their text head.
 */
type PanelKind = Exclude<ViewerKind, "none">;
function panelKind(path: string): PanelKind {
  const kind = viewerKind(path);
  return kind === "none" ? "text" : kind;
}

/** The mode badge for each kind: label, background, text color. */
const BADGE: Record<PanelKind, [string, string, string]> = {
  html: ["HTML", "rgba(59,130,246,0.15)", "#3b82f6"],
  image: ["IMAGE", "rgba(34,197,94,0.15)", "#22c55e"],
  pdf: ["PDF", "rgba(239,68,68,0.15)", "#ef4444"],
  docx: ["DOCX", "rgba(59,130,246,0.15)", "#3b82f6"],
  slides: ["SLIDES", "rgba(239,68,68,0.15)", "#ef4444"],
  sheet: ["SHEET", "rgba(34,197,94,0.15)", "#22c55e"],
  video: ["VIDEO", "rgba(34,197,94,0.15)", "#22c55e"],
  markdown: ["MARKDOWN", "rgba(168,85,247,0.15)", "#a855f7"],
  text: ["CODE", "rgba(234,179,8,0.15)", "#eab308"],
};

/** What was read for a path: the text of a document, a text head, or why not. */
interface Loaded {
  path: string;
  text?: string;
  head?: TextHead;
  error?: string;
}

interface PreviewPanelProps {
  onClose: () => void;
  /**
   * Bumped by App only when ⌘⇧B (or the palette) opens the panel. A new value
   * is served once: the editor of a code file once it has mounted, else the
   * panel's body. Opening a file never moves focus.
   */
  focusRequest?: number;
  /**
   * Story PO1: show in a PopupDialog over the window, not as the side column.
   * The same body, follow, LIVE and viewers; no path field or resize handle.
   */
  popOut?: boolean;
}

export default function PreviewPanel({ onClose, focusRequest = 0, popOut = false }: PreviewPanelProps) {
  /**
   * The document belongs to the tab, not to this component. That is what makes
   * it survive both a tab switch and the panel being closed, and it is why the
   * initialPath prop this used to take is gone: whoever wants to preview
   * something sets it on the tab and this follows.
   */
  const activeTabId = useTabStore((s) => s.activeTabId);
  const filePath = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.previewPath ?? "");
  const setPreviewPath = useTabStore((s) => s.setPreviewPath);
  // Where a path:line click asked to land; CodeView hands it to the editor of
  // that file, which applies it once and clears it here.
  const reveal = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.previewReveal ?? null);
  const clearPreviewReveal = useTabStore((s) => s.clearPreviewReveal);
  const revealApplied = useCallback((nonce: number) => clearPreviewReveal(activeTabId, nonce), [activeTabId, clearPreviewReveal]);
  const [inputPath, setInputPath] = useState("");
  const kind: PanelKind | null = filePath ? panelKind(filePath) : null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  /** Bumped to make BinaryView read its file again. */
  const [reloadKey, setReloadKey] = useState(0);
  const { width, onDragStart } = useDragWidth(280, 900, 480);
  // LIVE unless Dock or Pop out carried STATIC over (story PO1).
  const [autoRefresh, setAutoRefresh] = useState(() => carriedLive() ?? true);
  useEffect(() => clearCarriedLive(), []);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);
  const [watch, setWatch] = useState<WatchState | null>(null);
  /** The path whose last read said it is gone; its last content stays. */
  const [deletedPath, setDeletedPath] = useState<string | null>(null);
  const followRef = useRef<Follow | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Each load has an id; a result is applied only if it is newer than the last
  // one applied and still for the file shown, so a slow read of the last file,
  // or an older read of this one, never wins.
  const requestRef = useRef(0);
  const appliedRef = useRef(0);
  const pathRef = useRef(filePath);
  pathRef.current = filePath;
  // Only what was read for the file shown now; never a previous file's.
  const current = loaded && loaded.path === filePath ? loaded : null;

  // A path:line click on the file shown, past the end of the whole text the
  // editor holds: the file may have grown with no event yet, so the reveal
  // waits for a fresh read. Decided while rendering, before the editor sees it.
  const [seenReveal, setSeenReveal] = useState<number | null>(null);
  const [heldReveal, setHeldReveal] = useState<number | null>(null);
  if (reveal && reveal.nonce !== seenReveal) {
    setSeenReveal(reveal.nonce);
    const shown = current?.head;
    if (reveal.path === filePath && shown && !shown.truncated && !shown.binary && reveal.line > shown.text.split("\n").length) {
      setHeldReveal(reveal.nonce);
    }
  }

  /** Opening a document means setting it on the tab; the effect below loads it. */
  const openFile = useCallback((path: string) => {
    if (!path.trim()) return;
    setPreviewPath(activeTabId, path.trim());
  }, [activeTabId, setPreviewPath]);

  const loadContent = useCallback(async (path: string) => {
    const resolved = path.trim();
    if (!resolved) return;
    const fileKind = panelKind(resolved);
    const id = ++requestRef.current;
    const stillWanted = () => id > appliedRef.current && resolved === pathRef.current;
    const following = () => {
      const f = followRef.current;
      return f && !f.closed && f.path === resolved ? f : null;
    };
    const succeeded = () => {
      setDeletedPath((p) => (p === resolved ? null : p));
      const f = following();
      if (f) readSucceeded(f);
    };

    // PDF, Word and images: BinaryView reads the bytes itself.
    if (isBinaryKind(fileKind)) {
      setReloadKey((n) => n + 1);
      setLastUpdate(new Date());
      succeeded();
      return;
    }
    try {
      if (fileKind === "text") {
        const head = await invoke<TextHead>("read_text_head", { path: resolved, maxBytes: PANEL_TEXT_MAX_BYTES });
        if (!stillWanted()) return;
        appliedRef.current = id;
        setLoaded({ path: resolved, head });
      } else {
        const text = await invoke<string>("read_file", { path: resolved });
        if (!stillWanted()) return;
        appliedRef.current = id;
        setLoaded({ path: resolved, text });
      }
      setLastUpdate(new Date());
      succeeded();
    } catch (err) {
      if (!stillWanted()) return;
      appliedRef.current = id;
      const message = String(err);
      if (isNotFound(message)) {
        // "Deleted on disk" over the last content, if there is any.
        setDeletedPath(resolved);
        setLoaded((prev) => (prev && prev.path === resolved && prev.error === undefined ? prev : { path: resolved, error: message }));
        const f = following();
        if (f) readNotFound(f);
      } else {
        setLoaded({ path: resolved, error: message });
      }
    }
  }, []);

  // Follow the active tab's document: on mount, when it changes, and when the
  // user switches to a tab holding a different one. The old file's content
  // goes at once, so its editor unmounts, and any read in flight for it is
  // dropped.
  useEffect(() => {
    appliedRef.current = ++requestRef.current;
    setLoaded(null);
    if (filePath) {
      setInputPath(filePath);
      // BinaryView reads a new path by itself; bumping reloadKey too would
      // read it twice.
      if (isBinaryKind(viewerKind(filePath))) setLastUpdate(new Date());
      else loadContent(filePath);
    } else {
      setInputPath("");
    }
  }, [filePath, loadContent]);

  useEffect(() => {
    if (heldReveal === null) return;
    let gone = false;
    loadContent(pathRef.current).finally(() => {
      if (!gone) setHeldReveal((n) => (n === heldReveal ? null : n));
    });
    return () => { gone = true; };
  }, [heldReveal, loadContent]);

  // ⌘⇧B focus. A new request is remembered for the file shown when it came
  // and served once that file can take it, then spent: the editor reports
  // that it took focus, or the body is focused. Another file drops it.
  const servedFocus = useRef(0);
  const [focusFor, setFocusFor] = useState<string | null>(null);
  useEffect(() => {
    if (!focusRequest || focusRequest === servedFocus.current) return;
    servedFocus.current = focusRequest;
    setFocusFor(pathRef.current);
  }, [focusRequest]);
  useEffect(() => {
    setFocusFor((f) => (f !== null && f !== filePath ? null : f));
  }, [filePath]);
  const wantsFocus = focusFor !== null && focusFor === filePath;
  const editorTakesFocus = kind === "text" && !!current?.head && !current.head.binary;
  useEffect(() => {
    if (!wantsFocus) return;
    // A text file still loading: wait. One with an editor: CodeView focuses it.
    if (kind === "text" && (!current || editorTakesFocus)) return;
    bodyRef.current?.focus();
    setFocusFor(null);
  }, [wantsFocus, kind, current, editorTakesFocus]);

  const focusServed = useCallback(() => setFocusFor(null), []);

  const openInTab = useCallback(() => {
    if (!filePath) return;
    useTabStore.getState().addEditorTab(filePath);
    if (popOut) onClose();
  }, [filePath, popOut, onClose]);

  // Story RF2: show the file in the OS file manager (RF1's revealPath, which
  // only reveals and toasts on failure); the Preview stays as it is.
  const revealName = revealLabel();
  const revealFile = () => { void revealPath(filePath); };

  // Story PO1: what Dock and Pop out carry over: the file, LIVE, and the line
  // the code file's editor is on.
  const editorRef = useRef<monacoEditor.IStandaloneCodeEditor | null>(null);
  const onEditor = useCallback((e: monacoEditor.IStandaloneCodeEditor) => { editorRef.current = e; }, []);
  useEffect(() => { editorRef.current = null; }, [filePath]);
  const handover = useRef<() => Handover>(() => ({ live: true, tabId: "", path: "" }));
  handover.current = () => {
    const pos = kind === "text" && current?.head ? editorRef.current?.getPosition() : null;
    const away = !!pos && (pos.lineNumber > 1 || pos.column > 1);
    return {
      live: autoRefresh,
      tabId: activeTabId,
      path: filePath,
      at: pos && away ? { line: pos.lineNumber, col: pos.column } : undefined,
    };
  };
  useEffect(() => registerShownPreview(() => handover.current()), []);

  // Follow the file live with watch_file while LIVE is on. A new path, the
  // toggle going off or the panel closing stops it: timers cleared, watch
  // dropped, and a watch still in flight is unwatched when it lands.
  useEffect(() => {
    if (!filePath || !autoRefresh) {
      setWatch(null);
      return;
    }
    const f: Follow = newFollow(filePath, setWatch, () => { loadContent(filePath); });
    followRef.current = f;
    arm(f);
    return () => {
      closeFollow(f);
      if (followRef.current === f) followRef.current = null;
    };
  }, [filePath, autoRefresh, loadContent]);

  const pathWatch = autoRefresh && watch && watch.path === filePath ? watch : null;
  const showsLive = !!pathWatch && (pathWatch.status === "live" || pathWatch.status === "stale" || pathWatch.status === "arming");
  const notLive = pathWatch && (pathWatch.status === "failed" || pathWatch.status === "off") ? pathWatch.reason ?? "" : null;
  const deleted = deletedPath !== null && deletedPath === filePath && !current?.error;

  const handleOpen = () => {
    openFile(inputPath);
  };

  // One set of header controls, body and footer for both the side column and
  // the pop-out (story PO1).
  const badge = kind && (
    <span style={{
      fontSize: "9px",
      fontWeight: 700,
      fontFamily: "monospace",
      padding: "2px 6px",
      borderRadius: "4px",
      backgroundColor: BADGE[kind][1],
      color: BADGE[kind][2],
    }}>
      {BADGE[kind][0]}
    </span>
  );
  const liveButton = (
    <button
      onClick={() => setAutoRefresh(!autoRefresh)}
      style={{
        background: "none",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        padding: "2px 6px",
        fontSize: "10px",
        cursor: "pointer",
        color: autoRefresh ? "var(--accent)" : "var(--text-muted)",
        fontFamily: "monospace",
      }}
      title={autoRefresh ? "Auto-refresh ON" : "Auto-refresh OFF"}
    >
      {autoRefresh ? "LIVE" : "STATIC"}
    </button>
  );
  const refreshButton = (
    <button
      onClick={() => loadContent(filePath)}
      style={{
        background: "none",
        border: "none",
        color: "var(--text-muted)",
        cursor: "pointer",
        padding: "2px",
        borderRadius: "var(--radius-sm)",
      }}
      title="Refresh"
    >
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
        <path d="M2 8C2 4.68629 4.68629 2 8 2C10.0503 2 11.8567 3.0054 12.9282 4.5M14 8C14 11.3137 11.3137 14 8 14C5.9497 14 4.14329 12.9946 3.07178 11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
        <path d="M13 2V5H10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
        <path d="M3 14V11H6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    </button>
  );
  const body = (
    <div ref={bodyRef} tabIndex={-1} style={{ flex: 1, overflow: "auto", position: "relative", outline: "none" }}>
      {!filePath && (
        <div style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          height: "100%",
          gap: "16px",
          padding: "24px",
          color: "var(--text-muted)",
        }}>
          <svg width="48" height="48" viewBox="0 0 16 16" fill="none" style={{ opacity: 0.3 }}>
            <rect x="1" y="2" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="1"/>
            <path d="M1 5H15" stroke="currentColor" strokeWidth="1"/>
          </svg>
          <div style={{ textAlign: "center", fontSize: "13px" }}>
            <p style={{ fontWeight: 600, color: "var(--text-secondary)", marginBottom: "8px" }}>Preview</p>
            <p style={{ fontSize: "12px", lineHeight: 1.6 }}>
              Enter a file path above or click<br/>
              a file path in the terminal.
            </p>
            <div style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "6px",
              justifyContent: "center",
              marginTop: "12px",
            }}>
              {["Code", "Markdown", "HTML", "PDF", "Word", "Images"].map((t) => (
                <span key={t} style={{
                  fontSize: "10px",
                  fontWeight: 600,
                  fontFamily: "monospace",
                  padding: "2px 8px",
                  borderRadius: "4px",
                  border: "1px solid var(--border)",
                  color: "var(--text-muted)",
                }}>
                  {t}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {deleted && <Status>Deleted on disk</Status>}

      {kind && current?.error && (
        <Status>Can't open {filePath.split("/").pop() || filePath}: {current.error}</Status>
      )}

      {kind === "html" && current?.text !== undefined && (
        <iframe
          srcDoc={current.text}
          style={{
            width: "100%",
            height: "100%",
            border: "none",
            backgroundColor: "#fff",
          }}
          // Scripts run, but in an opaque origin: with allow-same-origin a
          // srcdoc page shares the app's origin and can reach Tauri IPC.
          sandbox="allow-scripts"
          title="HTML Preview"
        />
      )}

      {kind && isBinaryKind(kind) && (
        // PDF, Word and images, with the file tab's viewers. PDFs go to
        // pdf.js: frame-src is 'self', so a framed data: URL is blocked, and
        // WebKitGTK ships no built-in PDF viewer.
        <BinaryView path={filePath} reloadKey={reloadKey} />
      )}

      {kind === "markdown" && current?.text !== undefined && (
        // The same sanitized renderer as file tabs: raw HTML in a README
        // must not run with access to the app.
        <MarkdownView content={current.text} filePath={filePath} />
      )}

      {kind === "text" && current?.head && (
        <Suspense fallback={<div style={{ padding: "20px", color: "var(--text-muted)", fontSize: "12px" }}>Loading editor…</div>}>
          <CodeView
            path={filePath}
            head={current.head}
            reveal={reveal && reveal.nonce === heldReveal ? null : reveal}
            onRevealed={revealApplied}
            focusOnMount={wantsFocus}
            onFocused={focusServed}
            onOpenInTab={popOut ? undefined : openInTab}
            onEditor={onEditor}
          />
        </Suspense>
      )}
    </div>
  );
  const footer = filePath && (
    <div style={{
      padding: "4px 12px",
      borderTop: "1px solid var(--border)",
      fontSize: "10px",
      color: "var(--text-muted)",
      fontFamily: "monospace",
      display: "flex",
      alignItems: "center",
      gap: "8px",
      flexShrink: 0,
    }}>
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>
        {filePath.split("/").pop()}
      </span>
      {showsLive && (
        <span style={{ color: "var(--accent)", flexShrink: 0 }}>
          ● LIVE
        </span>
      )}
      {notLive !== null && <Status inline>Not live: {notLive}</Status>}
      {lastUpdate && (
        <span style={{ flexShrink: 0 }}>
          {lastUpdate.toLocaleTimeString()}
        </span>
      )}
    </div>
  );

  if (popOut) {
    const name = filePath.split("/").pop() || filePath;
    // A code file a tab can edit (as CodeView's own action offers), or any other kind.
    const head = current?.head;
    const opensInTab = !!filePath && (kind !== "text" || (!!head && !head.truncated && !head.lossy && !head.binary));
    return (
      <PopupDialog
        title={filePath ? <span title={filePath}>{name}</span> : "Preview"}
        onClose={onClose}
        actions={
          <>
            {badge}
            {liveButton}
            {refreshButton}
            {filePath && (
              <button type="button" className="ui-popup__btn" onClick={revealFile} title={revealName}>
                {revealName}
              </button>
            )}
            {opensInTab && (
              <button type="button" className="ui-popup__btn" onClick={openInTab} title="Open in a tab, where it can be edited">
                Open in a tab
              </button>
            )}
            <button type="button" className="ui-popup__btn" onClick={dockPreview} title="Dock in the side panel">
              Dock
            </button>
          </>
        }
      >
        {body}
        {footer}
      </PopupDialog>
    );
  }

  return (
    <div
      role="complementary"
      aria-label="Preview"
      style={{
        width: `${width}px`,
        height: "100%",
        display: "flex",
        flexDirection: "column",
        backgroundColor: "var(--bg-secondary)",
        borderLeft: "1px solid var(--border)",
        position: "relative",
        // Gives way, down to its minimum, before the terminal area does.
        flexShrink: 1,
        minWidth: 280,
      }}
    >
      {/* Resize handle */}
      <div
        onMouseDown={onDragStart}
        style={{
          position: "absolute",
          top: 0,
          left: "-3px",
          width: "6px",
          height: "100%",
          cursor: "col-resize",
          zIndex: 10,
        }}
      />

      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          padding: "8px 12px",
          borderBottom: "1px solid var(--border)",
          gap: "8px",
          flexShrink: 0,
        }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
          <rect x="1" y="2" width="14" height="12" rx="2" stroke="var(--accent)" strokeWidth="1.3"/>
          <path d="M1 5H15" stroke="var(--accent)" strokeWidth="1.3"/>
          <circle cx="3.5" cy="3.5" r="0.7" fill="#ef4444"/>
          <circle cx="5.5" cy="3.5" r="0.7" fill="#eab308"/>
          <circle cx="7.5" cy="3.5" r="0.7" fill="#22c55e"/>
        </svg>
        <span style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-primary)" }}>
          Preview
        </span>
        {badge}
        <div style={{ flex: 1 }} />
        {liveButton}
        {refreshButton}
        {filePath && (
          <button
            onClick={revealFile}
            title={revealName}
            aria-label={revealName}
            style={{
              background: "none",
              border: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              padding: "2px",
              borderRadius: "var(--radius-sm)",
            }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M1.5 3.5C1.5 2.67 2.17 2 3 2H6.5L8 3.5H13C13.83 3.5 14.5 4.17 14.5 5V12.5C14.5 13.33 13.83 14 13 14H3C2.17 14 1.5 13.33 1.5 12.5V3.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"/>
            </svg>
          </button>
        )}
        {filePath && (
          <button
            onClick={popOutPreview}
            title="Pop out"
            aria-label="Pop out"
            style={{
              background: "none",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
              padding: "2px 6px",
              fontSize: "10px",
              cursor: "pointer",
              color: "var(--text-muted)",
            }}
          >
            Pop out
          </button>
        )}
        <button
          onClick={onClose}
          title={`Close preview (${shortcutLabel("preview")})`}
          aria-label="Close preview"
          style={{
            background: "none",
            border: "none",
            color: "var(--text-muted)",
            cursor: "pointer",
            padding: "2px",
            borderRadius: "var(--radius-sm)",
          }}
          onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text-primary)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; }}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
            <path d="M4 4L12 12M12 4L4 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
          </svg>
        </button>
      </div>

      {/* File path input */}
      <div style={{
        display: "flex",
        alignItems: "center",
        gap: "6px",
        padding: "6px 12px",
        borderBottom: "1px solid var(--border)",
        flexShrink: 0,
      }}>
        <input
          ref={inputRef}
          type="text"
          value={inputPath}
          onChange={(e) => setInputPath(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleOpen();
            if (e.key === "Escape") inputRef.current?.blur();
          }}
          placeholder="/path/to/any/file (code, .md, .html, .pdf, images)"
          style={{
            flex: 1,
            backgroundColor: "var(--bg-primary)",
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-sm)",
            padding: "4px 8px",
            fontSize: "11px",
            color: "var(--text-primary)",
            fontFamily: '"JetBrains Mono", monospace',
            outline: "none",
          }}
          onFocus={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; }}
          onBlur={(e) => { e.currentTarget.style.borderColor = "var(--border)"; }}
        />
        <button
          onClick={handleOpen}
          style={{
            padding: "4px 10px",
            borderRadius: "var(--radius-sm)",
            fontSize: "11px",
            fontWeight: 600,
            border: "none",
            cursor: "pointer",
            backgroundColor: "var(--accent)",
            color: "#fff",
            flexShrink: 0,
          }}
        >
          Open
        </button>
      </div>

      {/* Preview content */}
      {body}

      {/* Footer */}
      {footer}
    </div>
  );
}
