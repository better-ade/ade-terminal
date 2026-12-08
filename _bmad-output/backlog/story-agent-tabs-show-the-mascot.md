---
type: story
title: "MT1: an agent's tab shows the ADE mascot"
parent: ""
covers: []
after: []
assignee: ""
risk: medium
hitl: false
---

# MT1: an agent's tab shows the ADE mascot

Status: **Approved** (owner, 2026-12-08: "on the ade-terminal tabs, when spawning an agent - let's use the mascot
icon on the tab"). Risk: **medium** (a UI feature; no process, vault or sign-in code). Review: the build's quick review
on the smaller model. Verification: the command in `docs/architecture.md`, unchanged.

Defaults the coordinator applied:
- "Spawning an agent" means what ADE already counts as an agent start: the agent picker's launch, and (with Agent
  status on) a `claude` typed by hand. Both go through `agentStarted` in `src/lib/rightPanel.ts`.
- The mascot stays on the tab until the tab closes. It is not saved with the session: a restored tab starts as a
  shell. The agent tracker can't be used instead, because it ends a session at the first pause in output.

## Today
Every terminal tab shows the same chevron. `src/components/TabBar.tsx:271-281`
```tsx
            {/* Tab type icon */}
            {tab.type === "editor" ? (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}
                stroke={isActive ? "#58a6ff" : "currentColor"} strokeWidth="1">
                ...
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ opacity: isActive ? 0.9 : 0.4, flexShrink: 0 }}>
                <path d="M5.5 4L9.5 8L5.5 12" stroke={isActive && activeTabs.has(tab.id) ? "#3fb950" : isActive ? "var(--accent)" : "currentColor"} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            )}
```
Both agent-start paths end here, and nothing marks the tab. `src/lib/rightPanel.ts:209-216`
```ts
/** An agent started in `paneId` of terminal tab `tabId`. */
function agentStarted(tabId: string, paneId: string): void {
  const store = useTabStore.getState();
  const tab = store.tabs.find((t) => t.id === tabId);
  if (!isTerminalTab(tab)) return;
  if (tab.trailPanel === undefined || tab.trailPanel === "dismissed") store.setTrailPanel(tabId, "open");
  if (!tab.trailFolder) void resolveTrailFolder(tabId, paneId);
}
```
The tab bar's unsaved per-tab facts live in `src/stores/paneMetaStore.ts:8-19` (`attention: Record<string, true>`,
`markAttention`).

## Change
**1. The mascot.** A new `src/components/AgentMascot.tsx`, the website's mascot (ade-website `site/index.html`,
viewBox `0 0 120 128`) without its shadow, ring and animation:
```tsx
/** The ADE agent mascot: the logo's hexagon with eyes and the prompt as its mouth. */
export default function AgentMascot({ dim }: { dim: boolean }) {
  return (
    <svg className="tab-mascot" width="14" height="14" viewBox="0 0 120 128" role="img" aria-label="Agent"
      style={{ opacity: dim ? 0.6 : 1, flexShrink: 0 }}>
      <path d="M60 18 L98.1 40 V84 L60 106 L21.9 84 V40 Z" fill="#FFFFFF" stroke="#0F0F10" strokeWidth="5" strokeLinejoin="round" />
      <circle cx="60" cy="18" r="6" fill="#0F0F10" />
      <circle cx="98.1" cy="84" r="6" fill="#0F0F10" />
      <circle cx="21.9" cy="84" r="6" fill="#FF5A1F" />
      <rect x="43" y="44" width="8" height="13" rx="4" fill="#0F0F10" />
      <rect x="69" y="44" width="8" height="13" rx="4" fill="#0F0F10" />
      <path d="M47 66 L56 73 L47 80" fill="none" stroke="#0F0F10" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="59.5" y="76" width="14" height="5" rx="2.5" fill="#FF5A1F" />
    </svg>
  );
}
```
**2. An agent start marks its tab** (unsaved, beside `attention`):
```diff
--- src/stores/paneMetaStore.ts
   attention: Record<string, true>;
+  /** Terminal tabs an agent was started in (story MT1); never saved. */
+  agentTabs: Record<string, true>;
   ...
+  markAgentTab: (tabId: string) => void;
 ...
+  agentTabs: {},
+  markAgentTab: (tabId) => set((s) => (s.agentTabs[tabId] ? s : { agentTabs: { ...s.agentTabs, [tabId]: true } })),
--- src/lib/rightPanel.ts
   if (!isTerminalTab(tab)) return;
+  usePaneCwd.getState().markAgentTab(tabId);   // story MT1: the tab shows the mascot
   if (tab.trailPanel === undefined || tab.trailPanel === "dismissed") store.setTrailPanel(tabId, "open");
```
**3. The tab bar shows it** in the chevron's place:
```diff
--- src/components/TabBar.tsx
-  const { cwds, projects, attention, collapsedGroups, toggleGroup, clearAttention } = usePaneCwd();
+  const { cwds, projects, attention, agentTabs, collapsedGroups, toggleGroup, clearAttention } = usePaneCwd();
 ...
-            ) : (
+            ) : agentTabs[tab.id] ? (
+              <AgentMascot dim={!isActive} />
+            ) : (
               <svg width="14" height="14" viewBox="0 0 16 16" ...
```
**4. Context store.** `.ade/context/code-trail.md` (which records `agentStarted`'s two paths) gains one line:
an agent start also marks the tab (`paneMetaStore.agentTabs`), and the tab bar shows the mascot for it.

## Acceptance criteria (vitest)
1. `mt1_agent_tab_shows_mascot` (`src/components/__tests__/TabBar.mascot.test.tsx`): a terminal tab in `agentTabs`
   renders `.tab-mascot` (14×14, `aria-label="Agent"`, the hexagon path) and no chevron. Another terminal tab keeps
   the chevron, and an editor tab keeps its file icon.
2. `mt1_picker_launch_marks_tab` (`src/lib/__tests__/rightPanel.test.ts`):
   `noteAgentLaunch(<pane>)` marks that pane's tab and no other.
3. `mt1_hook_start_marks_tab`: with `watchTrailAutoOpen` running, a PTY joining `agentStatusStore.byPty` marks its
   tab. A non-terminal tab is never marked.
4. `mt1_not_saved`: the saved session (`tabStore`'s persisted shape) carries no agent marker, so a restored tab shows
   the chevron.

## Not in this story
- Taking the mascot off when the agent quits (Agent status off can't tell).
- A different mascot per provider or role, or animating it.
- The Fleet cards and the phone remote's tab list.
