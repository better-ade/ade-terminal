import { useAgentStatusStore, type PendingPrompt } from "../stores/agentStatusStore";
import { allTabPanes, shownView, useTabStore, viewOfPane, type Tab } from "../stores/tabStore";
import { focusActiveTerminal } from "../hooks/useTerminal";

/**
 * Decisions (story DQ1): beside the scratchpad, one row per prompt an agent
 * is waiting on you for, in any tab. A row only shows that a prompt waits;
 * it never answers one. Rows come from the agent-status stream's `prompts`
 * (`.ade/context/agent-events.md`): the tool's name and the agent's id only.
 */

export type DecisionKind = "question" | "permission";

/** `AskUserQuestion` asks you something; any other tool asks permission. */
export function promptKind(tool: string | null): DecisionKind {
  return tool === "AskUserQuestion" ? "question" : "permission";
}

export interface DecisionRow {
  key: string;
  tabId: string;
  tabName: string;
  paneId: string;
  kind: DecisionKind;
  tool: string;
}

/** One row per pending prompt, in tab order, then pane order, oldest first. */
export function decisionRows(tabs: Tab[], promptsByPty: Record<number, PendingPrompt[]>): DecisionRow[] {
  const rows: DecisionRow[] = [];
  for (const tab of tabs) {
    for (const pane of allTabPanes(tab)) {
      if (pane.ptyId === null) continue;
      (promptsByPty[pane.ptyId] ?? []).forEach((p, i) => {
        rows.push({
          key: `${pane.ptyId}-${i}`,
          tabId: tab.id,
          tabName: tab.name,
          paneId: pane.id,
          kind: promptKind(p.tool),
          tool: p.tool ?? "unknown tool",
        });
      });
    }
  }
  return rows;
}

/** Bring the pane forward: its tab active, its view shown, the pane focused. */
export function goToPane(tabId: string, paneId: string) {
  const store = useTabStore.getState();
  store.setActiveTab(tabId);
  const tab = store.tabs.find((t) => t.id === tabId);
  const view = tab ? viewOfPane(tab, paneId) : undefined;
  if (tab && view && shownView(tab).id !== view.id) store.showView(tabId, view.id);
  store.setActivePaneInTab(tabId, paneId);
  // The pane may mount on this render; focus it now and once it has.
  if (!focusActiveTerminal()) requestAnimationFrame(() => focusActiveTerminal());
}

export default function DecisionsPanel() {
  const tabs = useTabStore((s) => s.tabs);
  const promptsByPty = useAgentStatusStore((s) => s.promptsByPty);
  const rows = decisionRows(tabs, promptsByPty);
  if (rows.length === 0) return null;
  return (
    <aside
      aria-label="Decisions"
      data-decisions
      style={{
        width: "240px",
        flexShrink: 0,
        borderLeft: "1px solid var(--border)",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
      }}
    >
      <div
        style={{
          padding: "8px 12px 4px",
          fontSize: "11px",
          fontWeight: 600,
          color: "var(--text-muted)",
          textTransform: "uppercase",
          letterSpacing: "0.04em",
        }}
      >
        Decisions ({rows.length})
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: "0 6px 6px", overflowY: "auto", flex: 1 }}>
        {rows.map((r) => (
          <li key={r.key}>
            <button
              type="button"
              onClick={() => goToPane(r.tabId, r.paneId)}
              title={`Go to ${r.tabName}`}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                gap: "2px",
                width: "100%",
                padding: "6px 8px",
                border: "none",
                borderRadius: "var(--radius-sm)",
                background: "transparent",
                color: "var(--text-primary)",
                cursor: "pointer",
                textAlign: "left",
              }}
              onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = "var(--bg-tertiary)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = "transparent"; }}
            >
              <span style={{ fontSize: "12px", fontWeight: 500, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {r.tabName}
              </span>
              <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                <span style={{ color: r.kind === "question" ? "var(--accent)" : "var(--yellow)" }}>{r.kind}</span>
                {" · "}
                <span style={{ fontFamily: "var(--font-mono)" }}>{r.tool}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
