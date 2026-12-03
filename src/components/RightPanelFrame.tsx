import { lazy, Suspense, useEffect, useState } from "react";
import { useTabStore } from "../stores/tabStore";
import { useDragWidth } from "../hooks/useDragWidth";
import { tabFolderPaneId } from "../lib/tabDisplay";
import { shortcutLabel } from "../lib/shortcuts";
import {
  useRightPanelStore,
  rightSideView,
  closeTrailPanel,
  resolveTrailFolder,
  TRAIL_PANEL_WIDTH_KEY,
} from "../lib/rightPanel";

// The trail and its code load only when the trail itself shows.
const TrailPanel = lazy(() => import("./codetrail/TrailPanel"));

/** The frame's minimum width (sidePanelLayout.test sums it with the terminal's 320). */
export const TRAIL_FRAME_MIN_WIDTH = 280;

/** The empty frame's message, with this platform's key for the toggle. */
export function emptyTrailMessage(mac?: boolean): string {
  return `No agent session in this tab, so there's no trail. ${shortcutLabel("toggleCodeTrail", mac)} or "Toggle Code trail" shows the folder's changes.`;
}

export const EMPTY_TRAIL_MESSAGE = emptyTrailMessage();

/**
 * Story CT7: the right-hand frame of a terminal tab, holding its Code trail
 * or, for a tab whose panel was never opened, the empty message. Small and
 * eager; shows only when `rightSideView` says "trail" or "empty" (no
 * Changes, Preview or Artifact open, a terminal tab, no zoomed pane).
 */
export default function RightPanelFrame({ zoomed }: { zoomed: boolean }) {
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const changes = useRightPanelStore((s) => s.changes);
  const preview = useRightPanelStore((s) => s.preview);
  const artifact = useRightPanelStore((s) => s.artifact);
  const view = rightSideView(tab, { changes, preview, artifact }, zoomed);
  const { width, onDragStart } = useDragWidth(TRAIL_FRAME_MIN_WIDTH, 4000, 480, {
    storageKey: TRAIL_PANEL_WIDTH_KEY,
    initialFraction: 0.4,
    keep: 320,
  });

  // Each time the trail shows without a folder (a refused or failed read, or a
  // restored tab that never resolved), read the tab's folder again.
  const tabId = tab?.id;
  const folder = tab?.trailFolder;
  const [tried, setTried] = useState<string | null>(null);
  useEffect(() => {
    setTried(null);
    if (view !== "trail" || folder || !tabId) return;
    const t = useTabStore.getState().tabs.find((x) => x.id === tabId);
    if (!t) return;
    let gone = false;
    void resolveTrailFolder(tabId, tabFolderPaneId(t)).then(() => { if (!gone) setTried(tabId); });
    return () => { gone = true; };
  }, [view, tabId, folder]);

  if (!tab || (view !== "trail" && view !== "empty")) return null;
  const failed = view === "trail" && !tab.trailFolder && !tab.trailFolderRefused && tried === tab.id;

  return (
    <aside
      aria-label="Code trail"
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
        minWidth: TRAIL_FRAME_MIN_WIDTH,
      }}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Code trail"
        onMouseDown={onDragStart}
        style={{ position: "absolute", top: 0, left: "-3px", width: "6px", height: "100%", cursor: "col-resize", zIndex: 10 }}
      />
      <div
        style={{
          display: "flex",
          alignItems: "center",
          padding: "6px 12px",
          borderBottom: "1px solid var(--border)",
          fontSize: 12,
          color: "var(--text-secondary)",
          flexShrink: 0,
        }}
      >
        <span style={{ flex: 1 }}>Code trail</span>
        <button
          type="button"
          aria-label="Close Code trail"
          title="Close"
          onClick={() => closeTrailPanel(tab.id)}
          style={{ background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: 14, padding: "0 4px" }}
        >
          ×
        </button>
      </div>
      {view === "empty" ? (
        <p style={{ margin: 0, padding: "16px 12px", fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
          {EMPTY_TRAIL_MESSAGE}
        </p>
      ) : failed ? (
        <p style={{ margin: 0, padding: "16px 12px", fontSize: 12, color: "var(--text-muted)" }}>
          Couldn't read this tab's folder. It is read again when an agent starts or the trail is shown.
        </p>
      ) : tab.trailFolder || tab.trailFolderRefused ? (
        <Suspense fallback={null}>
          <TrailPanel tabId={tab.id} folder={tab.trailFolder} refused={tab.trailFolderRefused} />
        </Suspense>
      ) : null}
    </aside>
  );
}
