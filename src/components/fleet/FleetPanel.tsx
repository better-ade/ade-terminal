import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import FleetTimeline from "./FleetTimeline";
import FleetSummary from "./FleetSummary";
import FleetGroups from "./FleetGroups";
import FleetScopeToggle from "./FleetScopeToggle";
import FleetGroupingToggle from "./FleetGroupingToggle";
import { useFleetData } from "../../hooks/useFleetData";
import { useFleetStore } from "../../stores/fleetStore";
import { useEscapeToClose } from "../useEscapeToClose";
import { useFocusTrap } from "../useFocusTrap";
import {
  clampPanelSize,
  currentWindowLabel,
  defaultPanelSize,
  loadPanelSize,
  rangeForWidth,
  savePanelSize,
  type PanelSize,
} from "../../lib/fleetPanelSize";

interface FleetPanelProps {
  activeCwd: string | null;
  onClose: () => void;
  onExpand: () => void;
}

/** Which edges a handle moves: the right edge, the bottom edge, or both. */
type Edge = "e" | "s" | "se";

/** The saved size, or the default, fitted to the window. */
function initialSize(label: string): PanelSize {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const saved = loadPanelSize(label);
  return saved ? clampPanelSize(saved, vw, vh) : defaultPanelSize(vw, vh);
}

/** A key typed into a text field is text, not a shortcut. */
function isTextField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

export default function FleetPanel({ activeCwd, onClose, onExpand }: FleetPanelProps) {
  const scope = useFleetStore((s) => s.scope);
  const { lanes, groups, totalCostCents, runningCount } = useFleetData(activeCwd, scope);
  const [now, setNow] = useState(() => Date.now());
  const [label] = useState(currentWindowLabel);
  const [size, setSize] = useState<PanelSize>(() => initialSize(label));
  const [fullScreen, setFullScreen] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  // Advance the live edge only while something is running.
  useEffect(() => {
    if (runningCount === 0) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [runningCount]);

  // Esc leaves full screen first; only a second press closes the panel.
  useEscapeToClose(() => (fullScreen ? setFullScreen(false) : onClose()));
  useFocusTrap(dialogRef);

  // Take focus on open, so Tab and F start in the dialog; give it back on close.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => { if (before && before !== document.body && before.isConnected) before.focus(); };
  }, []);

  // F toggles full screen, unless it is typed into a text field or carries a modifier.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "f" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTextField(e.target)) return;
      e.preventDefault();
      setFullScreen((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // A window made smaller pulls the panel in with it.
  useEffect(() => {
    const onResize = () => setSize((s) => clampPanelSize(s, window.innerWidth, window.innerHeight));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // The panel is centred, so an edge that follows the pointer grows it on both sides: twice the move.
  const startResize = (edge: Edge) => (e: ReactMouseEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const start = size;
    let latest = start;
    const onMove = (ev: MouseEvent) => {
      latest = clampPanelSize(
        {
          width: edge === "s" ? start.width : start.width + 2 * (ev.clientX - x0),
          height: edge === "e" ? start.height : start.height + 2 * (ev.clientY - y0),
        },
        window.innerWidth,
        window.innerHeight,
      );
      setSize(latest);
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      savePanelSize(label, latest);
    };
    document.body.style.cursor = edge === "e" ? "ew-resize" : edge === "s" ? "ns-resize" : "nwse-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  // 15 minutes at the old size, up to 60 when wide or full screen.
  const rangeMs = rangeForWidth(fullScreen ? Infinity : size.width);
  const from = now - rangeMs;
  const visible = lanes.filter((l) => (l.endTime ?? now) >= from);
  const doneCount = visible.filter((l) => l.status !== "running").length;

  return (
    <div
      className="subagent-panel-overlay"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={dialogRef}
        className={fullScreen ? "subagent-panel subagent-panel--full" : "subagent-panel"}
        role="dialog"
        aria-modal="true"
        aria-labelledby="fleet-panel-title"
        tabIndex={-1}
        data-range-minutes={Math.round(rangeMs / 60_000)}
        style={fullScreen ? undefined : { width: `${size.width}px`, height: `${size.height}px` }}
      >
        <div className="subagent-panel__header">
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <span id="fleet-panel-title">
              Fleet{activeCwd || scope === "all" ? "" : " (no active terminal)"}
            </span>
            <FleetScopeToggle />
            {scope === "all" && <FleetGroupingToggle />}
          </div>
          {/* The buttons live in one flex box so the header's space-between puts
              the title left and the controls right, instead of centring "↗". */}
          <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
            <button
              onClick={() => setFullScreen((v) => !v)}
              aria-label={fullScreen ? "Exit full screen" : "Full screen"}
              aria-pressed={fullScreen}
              title={fullScreen ? "Exit full screen (F)" : "Full screen (F)"}
              className="subagent-panel__close"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                {fullScreen ? (
                  <path d="M6 2V6H2M10 2V6H14M6 14V10H2M10 14V10H14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                ) : (
                  <path d="M2 6V2H6M14 6V2H10M2 10V14H6M14 10V14H10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                )}
              </svg>
            </button>
            <button
              onClick={onExpand}
              aria-label="Expand fleet to tab"
              className="subagent-panel__close"
              // .subagent-panel__close sets line-height: 0 for its 16px SVG child;
              // a text glyph needs a real line box or the hit target collapses.
              style={{ lineHeight: 1, fontSize: "15px" }}
            >
              ↗
            </button>
            <button onClick={onClose} aria-label="Close fleet panel" className="subagent-panel__close">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path d="M4 4L12 12M12 4L4 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
              </svg>
            </button>
          </div>
        </div>
        {/* .subagent-panel is overflow: hidden — without an explicit scroll
            container here, lanes past its height are silently clipped. */}
        <div style={{ padding: "8px 12px", overflowY: "auto", minHeight: 0, flex: 1 }}>
          <FleetSummary runningCount={runningCount} doneCount={doneCount} totalCostCents={totalCostCents} />
          {scope === "all" ? (
            <div style={{ marginTop: "8px" }}>
              <FleetGroups groups={groups} from={from} to={now} detailed />
            </div>
          ) : (
            <FleetTimeline lanes={visible} from={from} to={now} cwd={activeCwd} detailed />
          )}
        </div>
        {!fullScreen && (
          <>
            <div data-testid="fleet-resize-e" className="fleet-resize fleet-resize--e" aria-hidden="true"
                 onMouseDown={startResize("e")} />
            <div data-testid="fleet-resize-s" className="fleet-resize fleet-resize--s" aria-hidden="true"
                 onMouseDown={startResize("s")} />
            <div data-testid="fleet-resize-se" className="fleet-resize fleet-resize--se" aria-hidden="true"
                 onMouseDown={startResize("se")} />
          </>
        )}
      </div>
    </div>
  );
}
