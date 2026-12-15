import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from "react";
import { useTabStore, findAllPanes, OWN_VIEW, type View } from "../stores/tabStore";
import { usePaneCwd } from "../stores/paneMetaStore";
import { useAgentStatusStore, mostUrgent, type AgentState } from "../stores/agentStatusStore";
import { tabCwd, tabLabel } from "../lib/tabDisplay";
import { focusActiveTerminal } from "../hooks/useTerminal";
import { useOpenStatus, openStatusOf, clearOpenStatus } from "../lib/terminalOpen";
import SubTerminalNotice from "./SubTerminalNotice";
import AgentMascot from "./AgentMascot";
import ContextMenu from "./ContextMenu";
import "./SubTerminalStrip.css";

/** The id of the content area the strip's entries control (App sets it). */
export const SUB_TERMINAL_CONTENT_ID = "tab-content";
/**
 * Story FS1: the strip's fixed width in px, between the terminal area and the
 * docked panel (story FS2). The terminal area gives way, not the panel
 * (sidePanelLayout.test sums it).
 */
export const SUB_TERMINAL_STRIP_WIDTH = 64;
/** Background adds this close together are announced as one. */
const MERGE_MS = 1000;

// Hover, selection, the focus ring and the flash need pseudo-classes, so the
// strip carries its own rules (the UX spec's Look) in SubTerminalStrip.css. A
// bundled stylesheet, not a style element: the built app's CSP has a nonce in
// style-src, so a style element React inserts is blocked (hotfix 0.23.2).
const VISUALLY_HIDDEN: CSSProperties = {
  position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap",
};

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function prefersReducedMotion(): boolean {
  try {
    return !!window.matchMedia?.(REDUCED_MOTION).matches;
  } catch {
    return false;
  }
}

function onReducedMotionChange(notify: () => void): () => void {
  try {
    const query = window.matchMedia?.(REDUCED_MOTION);
    query?.addEventListener?.("change", notify);
    return () => query?.removeEventListener?.("change", notify);
  } catch {
    return () => {};
  }
}

/** Whether the person asked for less motion, following the setting as it changes. */
const useReducedMotion = () => useSyncExternalStore(onReducedMotionChange, prefersReducedMotion);

/** A view's agent state: the most urgent of its panes' (story FS1). */
function viewAgentState(view: View, byPty: Record<number, AgentState>): AgentState | null {
  return mostUrgent(findAllPanes(view.root).map((p) => (p.ptyId === null ? null : byPty[p.ptyId])));
}

/** What an entry's label says of its agent: only working and needs you stand out. */
const AGENT_WORDS: Record<AgentState, string> = {
  needsYou: "waiting for you",
  working: "working",
  waiting: "idle",
  ready: "idle",
  finished: "idle",
};
/** What it says of a typed command (story 9), as its mark's label does. */
const TYPED_WORDS = { starting: "starting", "not-typed": "command not typed" } as const;

/**
 * Story FS1: the agent mascot over the entry's name. It animates while the
 * view's agent is working (never under reduced motion), and is dim with no
 * agent. The mark shows the state without motion: a ring around the mascot
 * while it works (turning when animated, story FS2), a dot when it waits for you.
 */
function agentIcon(state: AgentState | null, still: boolean) {
  const animate = state === "working" && !still;
  return (
    <span className={animate ? "subterm-agent subterm-agent--animate" : "subterm-agent"} data-agent-state={state ?? "none"}>
      <AgentMascot dim={state === null} />
      {state === "needsYou" && (
        <span className="subterm-agent-mark" data-state="needsYou" role="img" aria-label="waiting for you" title="Waiting for you" />
      )}
      {state === "working" && <span className="subterm-agent-mark" data-state="working" role="img" aria-label="working" />}
    </span>
  );
}

/** The folder of a view's active pane, if known. */
function viewCwd(view: View, cwds: Record<string, string>): string | null {
  const panes = findAllPanes(view.root);
  const pane = panes.find((p) => p.id === view.activePaneId) ?? panes[0];
  return (pane && (cwds[pane.id] || pane.savedCwd || pane.initialCwd)) || null;
}

const tooltip = (name: string, cwd: string | null) => (cwd ? `${name} — ${cwd}` : name);

/** The second tooltip line of a sub-terminal another terminal opened. */
const openedFrom = (spawner: string | null) => (spawner ? `\nOpened from ${spawner}` : "");

/** Story 9: the spinner while a command is being typed, the mark when it wasn't. */
function statusMark(status: "starting" | "not-typed" | undefined) {
  if (status === "starting") return <span className="subterm-spinner" role="img" aria-label="starting" title="Starting: typing the command" />;
  if (status === "not-typed") return <span className="subterm-not-typed" role="img" aria-label="command not typed" title="Command not typed">!</span>;
  return null;
}

// App owns closing, so it can confirm first (useGuardedClose's requestCloseView).
const requestCloseView = (tabId: string, viewId: string) =>
  window.dispatchEvent(new CustomEvent("request-close-view", { detail: { tabId, viewId } }));

/**
 * The views of a terminal tab: its own terminal, pinned first, then each
 * sub-terminal in order, as a vertical strip beside the terminal, left of the
 * docked panel (stories FS1, FS2). Rendered only while the tab has a sub-terminal. Mounted for the tab
 * in sight whether or not it shows, so an entry added in the background
 * while it is mounted flashes once.
 */
export default function SubTerminalStrip({ tabId }: { tabId: string }) {
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === tabId));
  const showView = useTabStore((s) => s.showView);
  const cwds = usePaneCwd((s) => s.cwds);
  const openStatus = useOpenStatus();
  const byPty = useAgentStatusStore((s) => s.byPty);
  const reducedMotion = useReducedMotion();
  const [focusId, setFocusId] = useState<string | null>(null);
  // Story FS2: closing is only in an entry's menu, so no single click or key closes a sub-terminal.
  const [menu, setMenu] = useState<{ viewId: string; x: number; y: number; byKey: boolean } | null>(null);
  const [flashing, setFlashing] = useState<ReadonlySet<string>>(new Set());
  const seen = useRef<Set<string> | null>(null);
  if (seen.current === null) seen.current = new Set(tab?.viewOrder ?? []);
  const entryRefs = useRef(new Map<string, HTMLDivElement>());

  const viewOrder = tab?.viewOrder;
  const shown = tab?.shownView;
  // An entry closed from the keyboard takes the focus with it: the entry
  // above it gets it, once the close (after any confirm) removes it.
  const refocusAfter = useRef<{ viewId: string; order: string[] } | null>(null);
  useEffect(() => {
    const pending = refocusAfter.current;
    if (!pending || !viewOrder || viewOrder.includes(pending.viewId)) return;
    refocusAfter.current = null;
    // Only when focus was lost with the entry, not taken by something else meanwhile.
    if (document.activeElement && document.activeElement !== document.body) return;
    const left = pending.order.slice(0, pending.order.indexOf(pending.viewId)).reverse().find((id) => viewOrder.includes(id));
    const target = left ?? shown;
    if (target) {
      setFocusId(target);
      entryRefs.current.get(target)?.focus();
    }
  }, [viewOrder, shown]);
  // A close whose confirm was cancelled leaves nothing to refocus later.
  useEffect(() => {
    const onCancelled = (e: Event) => {
      const { tabId: t, viewId } = (e as CustomEvent).detail ?? {};
      if (t === tabId && refocusAfter.current?.viewId === viewId) refocusAfter.current = null;
    };
    window.addEventListener("close-view-cancelled", onCancelled);
    return () => window.removeEventListener("close-view-cancelled", onCancelled);
  }, [tabId]);

  // A view that appears while mounted and is not shown was added in the background.
  useEffect(() => {
    if (!viewOrder) return;
    const fresh = viewOrder.filter((id) => !seen.current!.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) seen.current!.add(id);
    const background = fresh.filter((id) => id !== shown);
    if (background.length > 0 && !prefersReducedMotion()) {
      setFlashing((prev) => new Set([...prev, ...background]));
    }
  }, [viewOrder, shown]);

  // The roving focus follows the selection when it changes, and the
  // selected entry is scrolled into view.
  useEffect(() => {
    setFocusId(null);
    if (shown) entryRefs.current.get(shown)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [shown]);

  // Story FS3: whether the scroller hides entries above or below, so the
  // stylesheet fades that edge. Measured on scroll, resize, add and close.
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ above: false, below: false });
  const measureMore = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const above = el.scrollTop > 1;
    const below = el.scrollHeight - el.scrollTop - el.clientHeight > 1;
    setMore((m) => (m.above === above && m.below === below ? m : { above, below }));
  }, []);
  useEffect(() => {
    measureMore();
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureMore);
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewOrder, measureMore]);

  if (!tab || !viewOrder || viewOrder.length < 2 || !shown) return null;

  const ownCwd = tabCwd(tab, cwds);
  const label = tabLabel(tab, ownCwd);
  const rovingId = focusId && viewOrder.includes(focusId) ? focusId : shown;

  const show = (viewId: string) => {
    showView(tabId, viewId);
    focusActiveTerminal();
  };
  const moveFocus = (viewId: string) => {
    setFocusId(viewId);
    entryRefs.current.get(viewId)?.focus();
  };
  const onKeyDown = (e: KeyboardEvent, viewId: string) => {
    const idx = viewOrder.indexOf(viewId);
    // A vertical list: up and down move; left and right still do, as on the old strip.
    const target =
      e.key === "ArrowDown" || e.key === "ArrowRight" ? viewOrder[idx + 1]
      : e.key === "ArrowUp" || e.key === "ArrowLeft" ? viewOrder[idx - 1]
      : e.key === "Home" ? viewOrder[0]
      : e.key === "End" ? viewOrder[viewOrder.length - 1]
      : undefined;
    if (["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      if (target) moveFocus(target);
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      show(viewId);
      return;
    }
    // Delete is the keyboard route to the entry's menu; the own entry has none.
    if (e.key === "Delete" && viewId !== viewOrder[0]) {
      e.preventDefault();
      const box = e.currentTarget.getBoundingClientRect();
      setMenu({ viewId, x: box.left, y: box.bottom, byKey: true });
    }
  };
  const closeFromMenu = ({ viewId, byKey }: NonNullable<typeof menu>) => {
    if (byKey) refocusAfter.current = { viewId, order: viewOrder };
    requestCloseView(tabId, viewId);
  };
  const dismissMenu = () => {
    if (menu?.byKey) entryRefs.current.get(menu.viewId)?.focus();
    setMenu(null);
  };

  const entry = (viewId: string, name: string, title: string, own: boolean) => {
    const selected = viewId === shown;
    const flash = flashing.has(viewId);
    const view = tab.views[viewId];
    const agent = view ? viewAgentState(view, byPty) : null;
    const typed = own ? undefined : openStatusOf(openStatus, tabId, viewId)?.status;
    // Story FS3: the own entry leads while an agent runs in it.
    const lead = own && agent !== null;
    // The label names the view and its state; the tooltip keeps the folder.
    const spoken = [name, lead && "lead agent", agent && AGENT_WORDS[agent], typed && TYPED_WORDS[typed]].filter(Boolean).join(", ");
    return (
      <div
        key={viewId}
        ref={(el) => { if (el) entryRefs.current.set(viewId, el); else entryRefs.current.delete(viewId); }}
        role="tab"
        className="subterm-entry"
        aria-selected={selected}
        aria-controls={SUB_TERMINAL_CONTENT_ID}
        aria-label={spoken}
        tabIndex={viewId === rovingId ? 0 : -1}
        title={lead ? `${title}\nLead agent` : title}
        data-flash={flash || undefined}
        data-lead={lead || undefined}
        style={flash ? { animation: "subterm-flash 1.2s ease-out 1" } : undefined}
        onAnimationEnd={() => setFlashing((prev) => { const next = new Set(prev); next.delete(viewId); return next; })}
        onFocus={() => setFocusId(viewId)}
        onClick={() => show(viewId)}
        onKeyDown={(e) => onKeyDown(e, viewId)}
        onContextMenu={(e) => {
          e.preventDefault();
          if (!own) setMenu({ viewId, x: e.clientX, y: e.clientY, byKey: false });
        }}
      >
        {lead && <span className="subterm-lead" role="img" aria-label="lead agent" />}
        {agentIcon(agent, reducedMotion)}
        <span className="subterm-name">{name}</span>
        {!own && statusMark(typed)}
      </div>
    );
  };

  const menuView = menu && viewOrder.includes(menu.viewId) ? tab.views[menu.viewId] : undefined;

  return (
    <>
      <div
        className="subterm-strip"
        role="tablist"
        aria-label={`Terminals in ${label}`}
        aria-orientation="vertical"
        style={{ width: SUB_TERMINAL_STRIP_WIDTH, flexShrink: 0, flexGrow: 0 }}
        // Focus leaving the strip: the selected entry is the way back in.
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusId(null); }}
      >
        {entry(viewOrder[0], label, tooltip(label, ownCwd), true)}
        <div className="subterm-divider" aria-hidden="true" />
        <div
          ref={scrollerRef}
          className="subterm-scroller"
          data-sub-scroller
          data-more-above={more.above || undefined}
          data-more-below={more.below || undefined}
          onScroll={measureMore}
        >
          {viewOrder.slice(1).map((id) => {
            const view = tab.views[id];
            if (!view) return null;
            const name = view.name ?? "Terminal";
            const by = view.spawnedBy;
            const spawner = by === OWN_VIEW ? label : by && tab.views[by] ? tab.views[by].name ?? "Terminal" : null;
            return entry(id, name, tooltip(name, viewCwd(view, cwds)) + openedFrom(spawner), false);
          })}
        </div>
      </div>
      {menu && menuView && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          focusFirst={menu.byKey}
          items={[{ label: `Close ${menuView.name ?? "Terminal"}`, action: () => closeFromMenu(menu) }]}
          onClose={dismissMenu}
        />
      )}
    </>
  );
}

/**
 * The view in sight's not-typed notice (story 9). App mounts it just above
 * the terminal, since the strip sits beside it (stories FS1, FS2).
 */
export function SubTerminalTypedNotice({ tabId }: { tabId: string }) {
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === tabId));
  const openStatus = useOpenStatus();
  const shown = tab?.shownView;
  if (!tab || tab.viewOrder.length < 2 || !shown) return null;
  const notTyped = openStatusOf(openStatus, tabId, shown);
  if (notTyped?.status !== "not-typed") return null;
  const shownRoot = tab.views[shown]?.root;
  const noticePane = shownRoot ? findAllPanes(shownRoot).find((p) => p.id === notTyped.paneId) : undefined;
  return (
    <SubTerminalNotice
      key={shown}
      firstWord={notTyped.firstWord}
      line={notTyped.line}
      why={notTyped.why}
      paneId={notTyped.paneId}
      ptyId={noticePane ? noticePane.ptyId : null}
      onDismiss={() => clearOpenStatus(tabId, shown)}
    />
  );
}

/**
 * The window's one live region for sub-terminals: a background add says
 * "Sub-terminal <name> opened in <tab>", adds within a second of the first
 * are merged, and an add with focus says nothing (the focus move is heard).
 */
export function SubTerminalAnnouncer() {
  // Each announcement is a new node: a live region reads changes, so the
  // same words set twice would otherwise be heard once.
  const [said, setSaid] = useState({ text: "", n: 0 });
  useEffect(() => {
    const pending = new Map<string, { names: string[]; timer: number }>();
    const unsubscribe = useTabStore.subscribe((state, prev) => {
      for (const t of state.tabs) {
        const before = prev.tabs.find((p) => p.id === t.id);
        if (!before || before.viewOrder === t.viewOrder) continue;
        for (const id of t.viewOrder) {
          if (before.viewOrder.includes(id)) continue;
          if (state.activeTabId === t.id && t.shownView === id) continue; // added with focus
          const name = t.views[id]?.name ?? "Terminal";
          const batch = pending.get(t.id);
          if (batch) {
            batch.names.push(name);
            continue;
          }
          const names = [name];
          const timer = window.setTimeout(() => {
            pending.delete(t.id);
            const now = useTabStore.getState().tabs.find((x) => x.id === t.id);
            if (!now) return;
            const label = tabLabel(now, tabCwd(now, usePaneCwd.getState().cwds));
            const text = names.length === 1 ? `Sub-terminal ${names[0]} opened in ${label}` : `${names.length} sub-terminals opened in ${label}`;
            setSaid((prev) => ({ text, n: prev.n + 1 }));
          }, MERGE_MS);
          pending.set(t.id, { names, timer });
        }
      }
    });
    // A command that wasn't typed: "npm: command not typed" (the name, never the command).
    const unsubscribeTyped = useOpenStatus.subscribe((state, prev) => {
      for (const [key, entry] of Object.entries(state.byView)) {
        if (entry.status !== "not-typed" || prev.byView[key]?.status === "not-typed") continue;
        const [tabId, viewId] = key.split("/");
        const name = useTabStore.getState().tabs.find((t) => t.id === tabId)?.views[viewId]?.name ?? "Terminal";
        setSaid((p) => ({ text: `${name}: command not typed`, n: p.n + 1 }));
      }
    });
    return () => {
      unsubscribe();
      unsubscribeTyped();
      for (const b of pending.values()) window.clearTimeout(b.timer);
    };
  }, []);
  return <div aria-live="polite" style={VISUALLY_HIDDEN}>{said.text && <span key={said.n}>{said.text}</span>}</div>;
}
