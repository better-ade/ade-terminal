import { requestNewTab } from "../lib/newTab";
import { requestSourceView } from "../lib/sourceTab";
import { requestConnect } from "../lib/connect";
import { requestCodeTrail } from "../lib/codeTrailOpen";
import { requestWelcome } from "../lib/welcome";
import { useState, useEffect, useRef, useMemo } from "react";
import { claimKeyboard } from "../lib/keyboardOwner";
import { modLabel, shortcutLabel as L } from "../lib/shortcuts";
import { useTabStore, shownView } from "../stores/tabStore";
import { useSettingsStore, themePresets, applyThemeToDOM } from "../stores/settingsStore";
import { useFleetStore } from "../stores/fleetStore";
import { usePaneCwd } from "../stores/paneMetaStore";
import { revealLabel, revealPath, tabRevealPath } from "../lib/reveal";
import { requestCloseAll, requestRestartTabs } from "../lib/restartTerminals";
import { invoke } from "@tauri-apps/api/core";
import { ADE_COMMANDS } from "../lib/adeCommands";
import { listSkills, type Skill } from "../lib/skills";
import { setSkillCommand } from "../lib/scratchpadAppend";
import { runInNewTab, sendToActiveTerminal } from "../lib/terminalCommands";

interface PaletteItem {
  id: string;
  label: string;
  shortcut?: string;
  category: string;
  /** Shown after the label, as plain text: a skill's description. */
  detail?: string;
  /** More text the search matches: an ADE entry's command ("ade doctor"). */
  keywords?: string;
  action: () => void;
}

const CATEGORY_COLORS: Record<string, string> = {
  Tabs: "#58a6ff",
  Panes: "#3fb950",
  Panels: "#bc8cff",
  Themes: "#d29922",
  Recording: "#ff7b72",
  Contracts: "#f0883e",
  ADE: "#39c5cf",
  Skills: "#f778ba",
};

// One import for every caller: two imports of the terminal module in flight
// at once is needless.
let terminalLoad: Promise<typeof import("../hooks/useTerminal")> | null = null;
const terminalModule = () => (terminalLoad ??= import("../hooks/useTerminal"));

const categoryColor = (cat: string) => CATEGORY_COLORS[cat] ?? "var(--text-muted)";

interface CommandPaletteProps {
  onClose: () => void;
  onToggleScratchpad: () => void;
  onOpenAgentPicker: () => void;
  onTogglePreview?: () => void;
  onToggleFileBrowser?: () => void;
  onOpenRecordings?: () => void;
}

export default function CommandPalette({ onClose, onToggleScratchpad, onOpenAgentPicker, onTogglePreview, onToggleFileBrowser, onOpenRecordings }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  // Hold the keyboard while this panel is open, so a click on a
  // non-focusable part of it does not send typing to the terminal behind.
  useEffect(() => claimKeyboard("command-palette"), []);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { tabs, activeTabId, addTab, setActiveTab } = useTabStore();
  // The ADE entries show only when ade is installed (story AP1).
  const [adeFound, setAdeFound] = useState(false);
  useEffect(() => {
    let live = true;
    invoke("check_command_exists", { command: "ade" }).then(() => { if (live) setAdeFound(true); }, () => {});
    return () => { live = false; };
  }, []);
  // Read on each open, from the folder the active pane is in then.
  const [skills, setSkills] = useState<Skill[]>([]);
  useEffect(() => {
    let live = true;
    void (async () => {
      const { tabs, activeTabId } = useTabStore.getState();
      const tab = tabs.find((t) => t.id === activeTabId);
      const paneId = tab ? shownView(tab).activePaneId : null;
      // No folder still lists the personal skills.
      const cwd = paneId ? await terminalModule().then((m) => m.getPtyCwd(paneId)).catch(() => null) : null;
      const found = await listSkills(cwd);
      if (live) setSkills(found);
    })().catch((e) => console.error("skills list failed", e));
    return () => { live = false; };
  }, []);

  const items = useMemo<PaletteItem[]>(() => {
    const activeTab = tabs.find((t) => t.id === activeTabId);
    const split = (direction: "horizontal" | "vertical") => {
      if (activeTab) {
        terminalModule().then(({ getPtyCwd }) => {
          const paneId = shownView(activeTab).activePaneId;
          getPtyCwd(paneId).then((cwd) => {
            useTabStore.getState().splitPane(activeTabId, paneId, direction, cwd);
          });
        });
      }
      onClose();
    };
    const actions: PaletteItem[] = [
      // Tab actions
      { id: "new-tab", label: "New Tab", shortcut: L("newTab"), category: "Tabs", action: () => { onClose(); requestNewTab(); } },
      { id: "connect", label: "Connect…", category: "Tabs", action: () => { onClose(); requestConnect(); } },
      { id: "close-tab", label: "Close Tab", shortcut: L("closeTab"), category: "Tabs", action: () => {
        // Through App's guarded close, which asks first over a busy pane.
        window.dispatchEvent(new CustomEvent("request-close-tab", { detail: { tabId: activeTabId } }));
        onClose();
      } },
      { id: "rename-tab", label: "Rename Tab", shortcut: L("renameTab"), category: "Tabs", action: () => { window.dispatchEvent(new CustomEvent("rename-active-tab")); onClose(); } },
      // The tab menu's items, through the same requests (story RT1).
      { id: "restart-terminal", label: "Restart Terminal", category: "Tabs", action: () => { requestRestartTabs([activeTabId]); onClose(); } },
      { id: "restart-all-terminals", label: "Restart All Terminals", category: "Tabs", action: () => { requestRestartTabs(tabs.map((t) => t.id)); onClose(); } },
      { id: "close-all", label: "Close All", category: "Tabs", action: () => { requestCloseAll(activeTabId); onClose(); } },
      // Split actions
      { id: "split-h", label: "Split Horizontally", shortcut: L("splitHorizontal"), category: "Panes", action: () => split("horizontal") },
      { id: "split-v", label: "Split Vertically", shortcut: L("splitVertical"), category: "Panes", action: () => split("vertical") },
      { id: "close-pane", label: "Close Pane", shortcut: L("closePane"), category: "Panes", action: () => {
        if (activeTab) {
          window.dispatchEvent(new CustomEvent("request-close-pane", { detail: { tabId: activeTabId, paneId: shownView(activeTab).activePaneId } }));
        }
        onClose();
      }},
      { id: "zoom-pane", label: "Zoom / Unzoom Pane", shortcut: L("zoomPane"), category: "Panes", action: () => {
        window.dispatchEvent(new CustomEvent("toggle-zoom-pane"));
        onClose();
      }},
      // Panels
      { id: "scratchpad", label: "Toggle Scratchpad", shortcut: L("scratchpad"), category: "Panels", action: () => { onToggleScratchpad(); onClose(); } },
      { id: "agents", label: "Launch AI Agent", shortcut: L("agentPicker"), category: "Panels", action: () => { onOpenAgentPicker(); } },
      { id: "file-browser", label: "Toggle File Browser", shortcut: L("fileBrowser"), category: "Panels", action: () => { onToggleFileBrowser?.(); onClose(); } },
      { id: "preview", label: "Toggle Preview Panel", shortcut: L("preview"), category: "Panels", action: () => { onTogglePreview?.(); onClose(); } },
      { id: "changes", label: "Toggle Changes Panel", shortcut: L("changes"), category: "Panels", action: () => { window.dispatchEvent(new CustomEvent("toggle-changes")); onClose(); } },
      { id: "artifacts", label: "Toggle Artifact Panel", category: "Panels", action: () => { window.dispatchEvent(new CustomEvent("toggle-artifacts")); onClose(); } },
      { id: "fleet", label: "Fleet: Toggle panel", shortcut: L("fleet"), category: "Panels", action: () => { window.dispatchEvent(new CustomEvent("toggle-fleet")); onClose(); } },
      { id: "fleet-all", label: "Fleet: All terminals", category: "Panels", action: () => {
        useFleetStore.getState().setScope("all");
        const existing = useTabStore.getState().tabs.find((t) => t.type === "fleet");
        if (existing) useTabStore.getState().setActiveTab(existing.id);
        else useTabStore.getState().addFleetTab();
        onClose();
      } },
      // The active tab's file, or else its folder (story RF1).
      { id: "reveal", label: revealLabel(), category: "Tabs", action: () => {
        onClose();
        void revealPath(activeTab ? tabRevealPath(activeTab, usePaneCwd.getState().cwds) : null);
      } },
      { id: "source-view", label: "Open source view", category: "Panels", action: () => { onClose(); requestSourceView(); } },
      { id: "code-trail", label: "Toggle Code trail", shortcut: L("toggleCodeTrail"), category: "Panels", action: () => { onClose(); requestCodeTrail(); } },
      { id: "fleet-tab", label: "Fleet: Open tab", category: "Panels", action: () => { useTabStore.getState().addFleetTab(); onClose(); } },
      { id: "tab-switcher", label: "Tabs: Go to tab", shortcut: L("tabSwitcher"), category: "Tabs", action: () => { onClose(); window.dispatchEvent(new CustomEvent("toggle-tab-switcher")); } },
      { id: "tab-reopen", label: "Tabs: Reopen closed tab", shortcut: L("reopenTab"), category: "Tabs", action: () => { onClose(); useTabStore.getState().reopenClosedTab(); } },
      { id: "welcome", label: "Show welcome and tour", category: "Help", action: () => { onClose(); requestWelcome(); } },
      { id: "shortcuts", label: "Help: Keyboard shortcuts", shortcut: L("shortcuts"), category: "Help", action: () => { window.dispatchEvent(new CustomEvent("toggle-shortcuts")); onClose(); } },
      { id: "mcp-library", label: "MCP: Library of servers for Claude Code", shortcut: L("integrations"), category: "Integrations", action: () => { window.dispatchEvent(new CustomEvent("toggle-integrations")); onClose(); } },
      { id: "anti-slop", label: "Anti-slop: Check changes and the ADE plugin", category: "Integrations", action: () => { window.dispatchEvent(new CustomEvent("open-antislop")); onClose(); } },
      { id: "secrets-vault", label: "Secrets: Vault (system keychain)", category: "Integrations", action: () => { window.dispatchEvent(new CustomEvent("open-secrets")); onClose(); } },
      { id: "tokens-panel", label: "Tokens: Usage, cost and ways to save", shortcut: L("tokens"), category: "Tokens", action: () => { window.dispatchEvent(new CustomEvent("toggle-tokens")); onClose(); } },
      { id: "contracts-workbench", label: "Contracts: Open workbench (tests, deploy & call)", category: "Contracts", action: () => { window.dispatchEvent(new CustomEvent("contracts-workbench")); onClose(); } },
      { id: "contracts-panel", label: "Contracts: Open panel", shortcut: L("contracts"), category: "Contracts", action: () => { window.dispatchEvent(new CustomEvent("toggle-contracts")); onClose(); } },
      ...([
        ["build", "Contracts: Build"],
        ["test", "Contracts: Test"],
        ["gas", "Contracts: Test with gas report"],
        ["coverage", "Contracts: Coverage"],
        ["slither", "Contracts: Analyze with Slither"],
        ["node", "Contracts: Start local chain"],
      ] as const).map(([id, label]) => ({
        id: `contracts-${id}`, label, category: "Contracts",
        action: () => { window.dispatchEvent(new CustomEvent("contracts-run", { detail: { id } })); onClose(); },
      })),
      { id: "browser", label: "Open Browser Tab", category: "Tabs", action: () => {
        useTabStore.getState().addBrowserTab();
        onClose();
      }},
      { id: "settings", label: "Open Settings", shortcut: L("settings"), category: "Panels", action: () => { useSettingsStore.getState().setShowSettings(true); onClose(); } },
      { id: "search", label: "Search in Terminal", shortcut: L("find"), category: "Panels", action: () => { onClose(); window.dispatchEvent(new CustomEvent("open-terminal-search")); } },
      { id: "rec-start", label: "Start Recording", category: "Recording", action: () => {
        if (activeTab) {
          import("../hooks/useTerminalRecording").then(({ useRecordingStore }) => {
            useRecordingStore.getState().startRecording(shownView(activeTab).activePaneId);
          });
        }
        onClose();
      }},
      { id: "rec-stop", label: "Stop Recording", category: "Recording", action: () => {
        if (activeTab) {
          import("../hooks/useTerminalRecording").then(({ useRecordingStore }) => {
            useRecordingStore.getState().stopRecording(shownView(activeTab).activePaneId);
          });
        }
        onClose();
      }},
      { id: "rec-view", label: "View Recordings", category: "Recording", action: () => {
        onOpenRecordings?.();
        onClose();
      }},
      ...themePresets.map((theme) => ({
        id: `theme-${theme.id}`,
        label: `Theme: ${theme.name}`,
        category: "Themes",
        action: () => {
          useSettingsStore.getState().setTheme(theme.id);
          applyThemeToDOM(useSettingsStore.getState().getActiveTheme());
          onClose();
        },
      })),
    ];

    tabs.forEach((tab, idx) => {
      actions.push({
        id: `switch-tab-${tab.id}`,
        label: `Switch to: ${tab.name}`,
        shortcut: idx < 9 ? `${modLabel()}${idx + 1}` : undefined,
        category: "Tabs",
        action: () => { setActiveTab(tab.id); onClose(); },
      });
    });

    // A view runs in a new tab in the active pane's folder; anything else is
    // typed on the active terminal's prompt, without Enter (src/lib/adeCommands.ts).
    if (adeFound) {
      const paneId = activeTab ? shownView(activeTab).activePaneId : null;
      for (const { command, label, kind } of ADE_COMMANDS) {
        actions.push({
          id: `ade-${command}`,
          label,
          category: "ADE",
          keywords: command,
          action: () => {
            onClose();
            if (kind === "type") {
              void sendToActiveTerminal(`${command} `, false).catch((e) => console.error("ade type failed", e));
              return;
            }
            void (async () => {
              const cwd = paneId ? await (await terminalModule()).getPtyCwd(paneId) : null;
              await runInNewTab(command, cwd ?? undefined, command);
            })().catch((e) => console.error("ade run failed", e));
          },
        });
      }
    }

    for (const { name, description } of skills) {
      actions.push({
        id: `skill-${name}`,
        label: `Skill: ${name}`,
        detail: description,
        category: "Skills",
        keywords: `/${name} ${description ?? ""}`,
        action: () => { onClose(); setSkillCommand(name); },
      });
    }

    return actions;
  }, [tabs, activeTabId, addTab, setActiveTab, onClose, onToggleScratchpad, onOpenAgentPicker, onTogglePreview, onToggleFileBrowser, onOpenRecordings, adeFound, skills]);

  const filtered = useMemo(() => {
    if (!query) return items;
    const q = query.toLowerCase();
    return items.filter(item =>
      item.label.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) ||
      (item.shortcut?.toLowerCase().includes(q)) ||
      (item.keywords?.toLowerCase().includes(q))
    );
  }, [items, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const el = list.children[selectedIndex] as HTMLElement;
    if (el) el.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && filtered[selectedIndex]) {
      e.preventDefault();
      filtered[selectedIndex].action();
    }
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2500,
        backgroundColor: "rgba(0, 0, 0, 0.5)",
        display: "flex",
        justifyContent: "center",
        paddingTop: "80px",
      }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        style={{
          width: "520px",
          maxHeight: "420px",
          backgroundColor: "var(--bg-secondary)",
          border: "1px solid var(--border-strong)",
          borderRadius: "12px",
          boxShadow: "0 24px 80px rgba(0, 0, 0, 0.6)",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Search input */}
        <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)" }}>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Type a command..."
            style={{
              width: "100%",
              backgroundColor: "var(--bg-primary)",
              border: "1px solid var(--border)",
              borderRadius: "8px",
              padding: "10px 14px",
              fontSize: "14px",
              color: "var(--text-primary)",
              outline: "none",
              fontFamily: '"JetBrains Mono", monospace',
            }}
            onFocus={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; }}
            onBlur={(e) => { e.currentTarget.style.borderColor = "var(--border)"; }}
          />
        </div>

        {/* Results */}
        <div ref={listRef} style={{ flex: 1, overflowY: "auto", padding: "4px 0" }}>
          {filtered.length === 0 ? (
            <div style={{ padding: "20px", textAlign: "center", color: "var(--text-muted)", fontSize: "13px" }}>
              No matching commands
            </div>
          ) : (
            filtered.map((item, i) => (
              <div
                key={item.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "8px 16px",
                  cursor: "pointer",
                  backgroundColor: i === selectedIndex ? "var(--accent-subtle)" : "transparent",
                  borderLeft: i === selectedIndex ? "2px solid var(--accent)" : "2px solid transparent",
                }}
                onMouseEnter={() => setSelectedIndex(i)}
                onClick={() => item.action()}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
                  <span
                    style={{
                      fontSize: "9px",
                      fontWeight: 700,
                      fontFamily: "monospace",
                      color: categoryColor(item.category),
                      backgroundColor: categoryColor(item.category) + "20",
                      padding: "2px 5px",
                      borderRadius: "3px",
                      minWidth: "44px",
                      textAlign: "center",
                    }}
                  >
                    {item.category}
                  </span>
                  <span style={{ fontSize: "13px", color: i === selectedIndex ? "var(--text-primary)" : "var(--text-secondary)" }}>
                    {item.label}
                  </span>
                  {item.detail && (
                    <span style={{ fontSize: "11px", color: "var(--text-muted)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {item.detail}
                    </span>
                  )}
                </div>
                {item.shortcut && (
                  <kbd
                    style={{
                      fontSize: "11px",
                      fontFamily: "monospace",
                      fontWeight: 500,
                      color: "var(--text-muted)",
                      backgroundColor: "var(--bg-tertiary)",
                      padding: "2px 8px",
                      borderRadius: "4px",
                      border: "1px solid var(--border)",
                    }}
                  >
                    {item.shortcut}
                  </kbd>
                )}
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            padding: "8px 16px",
            borderTop: "1px solid var(--border)",
            display: "flex",
            gap: "16px",
            fontSize: "11px",
            color: "var(--text-muted)",
            fontFamily: "monospace",
          }}
        >
          <span>↑↓ navigate</span>
          <span>↵ select</span>
          <span>esc close</span>
        </div>
      </div>
    </div>
  );
}
