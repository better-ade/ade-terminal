// Story AV1: the Artifact panel. The page itself is a native child web view
// (src-tauri/src/artifact.rs) laid over this panel's body; this component owns
// the tabs and the chrome, and keeps the web view on the body (or hidden).
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useDragWidth } from "../../hooks/useDragWidth";
import { isArtifactUrl } from "../../lib/artifactLinks";
import {
  activeTab, blockedOffer, loadTabs, openInBrowser, saveTabs, tabsReducer, viewerCall, webviewBounds,
  type BlockedOffer, type Rect,
} from "../../lib/artifactViewer";
import "./ArtifactPanel.css";

/** How often the web view's place is checked (layout, dialogs over the panel). */
const SYNC_MS = 150;
/** A bar URL swapped in this soon before the pointer goes down is ignored (N4). */
const SWAP_GUARD_MS = 300;
/** How long a pointer-down keeps the URL it saw, waiting for its click. */
const ARMED_MS = 2000;

interface ArtifactPanelProps {
  /** The link to open; a new `seq` opens it again. */
  request: { url: string; seq: number } | null;
  onClose: () => void;
}

/** A call to the native viewer, in order with every other (`viewerCall`). */
const call = (cmd: string, args?: Record<string, unknown>) => viewerCall((c, a) => invoke(c, a), cmd, args);
const browse = (url: string) => openInBrowser(openUrl, url);

const toRect = (r: DOMRect): Rect => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });

/** Whether DOM content (a dialog, a menu, a toast) sits over `body`. The native view is not in the DOM. */
function coveredByDom(body: HTMLElement, r: DOMRect): boolean {
  if (typeof document.elementFromPoint !== "function") return false;
  const pts: [number, number][] = [
    [(r.left + r.right) / 2, (r.top + r.bottom) / 2],
    [r.left + 2, r.top + 2],
    [r.right - 2, r.top + 2],
    [r.left + 2, r.bottom - 2],
    [r.right - 2, r.bottom - 2],
  ];
  return pts.some(([x, y]) => {
    const el = document.elementFromPoint(x, y);
    return el !== null && !body.contains(el);
  });
}

export default function ArtifactPanel({ request, onClose }: ArtifactPanelProps) {
  const { width, onDragStart } = useDragWidth(360, 1100, 520);
  const [state, dispatch] = useReducer(tabsReducer, undefined, loadTabs);
  const [address, setAddress] = useState("");
  const [status, setStatus] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  /** What the viewer last refused; only a click on the bar opens it. */
  const [blocked, setBlocked] = useState<BlockedOffer | null>(null);
  /** The bar's offer, the one before it, and when it was shown (N4). */
  const offerRef = useRef<{ now: BlockedOffer | null; prev: BlockedOffer | null; at: number }>({ now: null, prev: null, at: 0 });
  /** The URL the bar showed when the pointer went down on "Open in browser". */
  const armed = useRef<{ url: string; at: number } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef(state);
  const menuRef = useRef(false);
  const dragging = useRef(false);
  /** The URL the web view was last sent to, and its last bounds (JSON). */
  const opened = useRef<string | null>(null);
  const sent = useRef<string | null>(null);

  stateRef.current = state;
  menuRef.current = menuOpen;
  const tab = activeTab(state);

  useEffect(() => {
    if (request) dispatch({ type: "open", url: request.url });
  }, [request]);

  useEffect(() => {
    saveTabs(state);
  }, [state]);

  const tabUrl = tab?.url;
  useEffect(() => {
    if (tabUrl) setAddress(tabUrl);
  }, [tabUrl]);

  const fail = useCallback((e: unknown) => setStatus(String(e)), []);

  const showOffer = useCallback((o: BlockedOffer | null) => {
    offerRef.current = o ? { now: o, prev: offerRef.current.now, at: Date.now() } : { now: null, prev: null, at: 0 };
    if (!o) armed.current = null;
    setBlocked(o);
  }, []);

  /** The URL the user saw: one swapped in under `SWAP_GUARD_MS` ago does not count. */
  const shownUrl = (): string | null => {
    const { now, prev, at } = offerRef.current;
    if (!now) return null;
    return prev && Date.now() - at < SWAP_GUARD_MS ? prev.url : now.url;
  };

  const openBlockedUrl = (): string | null => {
    const a = armed.current;
    armed.current = null;
    return a && Date.now() - a.at < ARMED_MS ? a.url : shownUrl();
  };

  /** Puts the web view on the body, opens the active tab, or hides it. */
  const sync = useCallback(() => {
    const panel = panelRef.current;
    const body = bodyRef.current;
    const current = activeTab(stateRef.current);
    if (!panel || !body) return;
    if (!current) {
      if (opened.current) void call("artifact_close").catch(fail);
      opened.current = null;
      sent.current = null;
      return;
    }
    const bodyRect = body.getBoundingClientRect();
    const b = webviewBounds({
      body: toRect(bodyRect),
      panel: toRect(panel.getBoundingClientRect()),
      window: { width: window.innerWidth, height: window.innerHeight },
      visible: document.visibilityState !== "hidden",
      covered: menuRef.current || dragging.current || coveredByDom(body, bodyRect),
    });
    if (!b) {
      if (opened.current && sent.current !== "null") void call("artifact_bounds", { bounds: null }).catch(fail);
      sent.current = "null";
      return;
    }
    const key = JSON.stringify(b);
    if (opened.current !== current.url) {
      opened.current = current.url;
      sent.current = key;
      void call("artifact_open", { url: current.url, bounds: b }).catch(fail);
      return;
    }
    if (sent.current !== key) {
      sent.current = key;
      void call("artifact_bounds", { bounds: b }).catch(fail);
    }
  }, [fail]);

  useEffect(() => {
    sync();
    const timer = window.setInterval(sync, SYNC_MS);
    window.addEventListener("resize", sync);
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(sync) : null;
    if (ro && panelRef.current) ro.observe(panelRef.current);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", sync);
      ro?.disconnect();
    };
  }, [sync]);

  // Closing the panel destroys the web view (its sign-in stays in its store).
  useEffect(() => () => { void call("artifact_close").catch(() => {}); }, []);

  useEffect(() => {
    const offs: Promise<UnlistenFn>[] = [
      listen<string>("artifact-title", (e) => dispatch({ type: "title", title: String(e.payload ?? "") })),
      listen<string>("artifact-url", (e) => setAddress(String(e.payload ?? ""))),
      listen<{ url: string; reason: string }>("artifact-blocked", (e) => {
        const offer = blockedOffer(e.payload, activeTab(stateRef.current)?.url ?? null);
        if (offer) showOffer(offer);
      }),
    ];
    return () => { for (const off of offs) void off.then((f) => f()).catch(() => {}); };
  }, [showOffer]);

  const startDrag = (e: React.MouseEvent<HTMLElement>) => {
    dragging.current = true;
    sync();
    const up = () => {
      dragging.current = false;
      document.removeEventListener("mouseup", up);
    };
    document.addEventListener("mouseup", up);
    onDragStart(e);
  };

  const go = () => {
    const url = address.trim();
    if (!isArtifactUrl(url)) {
      setStatus("Only claude.ai artifact links open here.");
      return;
    }
    setStatus("");
    if (tab?.url === url) opened.current = null;
    dispatch({ type: "open", url });
  };

  const signOut = () => {
    setMenuOpen(false);
    setStatus("Signing out…");
    void call("artifact_sign_out")
      .then(() => {
        setStatus("Signed out of claude.ai in this panel.");
        sent.current = null; // the view was made again: place it afresh
      })
      .catch(fail);
  };

  return (
    <div ref={panelRef} role="complementary" aria-label="Artifact" className="av-panel" style={{ width: `${width}px` }}>
      <div className="av-resize" onMouseDown={startDrag} />

      <div className="av-header">
        <span className="av-title" title={tab?.title}>{tab?.title ?? "Artifact"}</span>
        <div className="av-spacer" />
        <button className="av-icon-btn" aria-label="Reload" title="Reload" disabled={!tab}
          onClick={() => void call("artifact_reload").catch(fail)}>↻</button>
        <button className="av-icon-btn" aria-label="Open in browser" title="Open in browser" disabled={!tab}
          onClick={() => { if (tab) browse(tab.url).catch(fail); }}>↗</button>
        <div className="av-menu-wrap">
          <button className="av-icon-btn" aria-label="More" aria-haspopup="menu" aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}>⋯</button>
          {menuOpen && (
            <div role="menu" className="av-menu" onKeyDown={(e) => { if (e.key === "Escape") setMenuOpen(false); }}>
              <button role="menuitem" className="av-menu-item" onClick={signOut}>Sign out</button>
            </div>
          )}
        </div>
        <button className="av-icon-btn" aria-label="Close Artifact panel" title="Close" onClick={onClose}>✕</button>
      </div>

      <div className="av-address">
        <input aria-label="Address" className="av-address-input" value={address} spellCheck={false}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") go(); }} />
      </div>

      {state.tabs.length > 0 && (
        <div role="tablist" aria-label="Artifacts" className="av-tabs">
          {state.tabs.map((t) => (
            <div key={t.id} className="av-tab" data-active={t.id === state.active}>
              <button role="tab" aria-selected={t.id === state.active} className="av-tab-btn" title={t.url}
                onClick={() => {
                  if (t.id === state.active) opened.current = null; // back to the artifact
                  dispatch({ type: "activate", id: t.id });
                }}>{t.title}</button>
              <button className="av-tab-close" aria-label={`Close ${t.title}`}
                onClick={() => dispatch({ type: "close", id: t.id })}>×</button>
            </div>
          ))}
        </div>
      )}

      <div role="status" className="av-status">{status}</div>

      {blocked && (
        <div className="av-blocked" role="group" aria-label="Blocked in the viewer">
          <span className="av-blocked-text" title={blocked.url}>{blocked.text}</span>
          <button className="av-blocked-open"
            onPointerDown={() => { const url = shownUrl(); armed.current = url ? { url, at: Date.now() } : null; }}
            onClick={() => { const url = openBlockedUrl(); showOffer(null); if (url) browse(url).catch(fail); }}>Open in browser</button>
          <button className="av-icon-btn" aria-label="Dismiss" onClick={() => showOffer(null)}>×</button>
        </div>
      )}

      <div ref={bodyRef} className="av-body">
        {!tab && <p className="av-empty">Click a claude.ai artifact link in a terminal to open it here.</p>}
      </div>
    </div>
  );
}
