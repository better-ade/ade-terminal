import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { claimKeyboard } from "../lib/keyboardOwner";
import { noteAgentLaunch } from "../lib/rightPanel";
import { invoke } from "@tauri-apps/api/core";
import { useTabStore } from "../stores/tabStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useAgentTrackerStore } from "../stores/agentTrackerStore";
import { ConnectionPaneError, runInNewTabPane, typeWhenReady } from "../lib/terminalCommands";
import { paneBusy } from "../hooks/useTerminal";
import { usePaneCwd } from "../stores/paneMetaStore";
import { buildLaunchCommand, type Provider } from "../lib/agentCommand";
import { loadLaunchRules, RULES_UNAVAILABLE } from "../lib/launchRules";
import { PROVIDERS, binaryFor, type ProviderInfo } from "../data/providers";

interface AgentPickerProps {
  onClose: () => void;
}

/** A provider's tile text: the first two letters of its name. */
const tileText = (p: ProviderInfo) => p.name.slice(0, 2).toUpperCase();

/** The agent picker: launches an AI CLI in this terminal or a new tab. */
export default function AgentPicker({ onClose }: AgentPickerProps) {
  const [query, setQuery] = useState("");
  // Hold the keyboard while this panel is open, so a click on a
  // non-focusable part of it does not send typing to the terminal behind.
  useEffect(() => claimKeyboard("agent-picker"), []);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [continuousMode, setContinuousMode] = useState(false);
  const [showDisclaimer, setShowDisclaimer] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [installedProviders, setInstalledProviders] = useState<Set<Provider>>(new Set());
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const getActivePtyId = useTabStore((s) => s.getActivePtyId);
  const getActivePane = useTabStore((s) => s.getActivePane);
  const defaultProvider = useSettingsStore((s) => s.defaultProvider);
  const setDefaultProvider = useSettingsStore((s) => s.setDefaultProvider);

  // Detect installed CLI providers on mount
  useEffect(() => {
    const detect = async () => {
      const installed = new Set<Provider>();
      for (const p of PROVIDERS) {
        try {
          await invoke<string>("check_command_exists", { command: binaryFor(p.id) });
          installed.add(p.id);
        } catch {
          // not installed
        }
      }
      setInstalledProviders(installed);
    };
    detect();
  }, []);

  // The default provider's row comes first; the rest keep their order.
  const filtered = useMemo(() => {
    const rows = [...PROVIDERS].sort((a, b) => Number(b.id === defaultProvider) - Number(a.id === defaultProvider));
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((p) => p.name.toLowerCase().includes(q) || binaryFor(p.id).includes(q));
  }, [query, defaultProvider]);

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
  }, [selectedIndex, filtered]);

  /** Build the command that launches a CLI. Returns null after reporting why. */
  const buildCommand = useCallback(async (provider: Provider) => {
    // Clear first: an error from a previous attempt must not outlive the
    // attempt that replaces it.
    setLaunchError(null);
    // No rules, no launch.
    let rules;
    try {
      rules = await loadLaunchRules();
    } catch (err) {
      setLaunchError(`${RULES_UNAVAILABLE}: ${err}`);
      return null;
    }
    const ollamaModel = useSettingsStore.getState().ollamaModel;
    return buildLaunchCommand(provider, { rules, continuous: continuousMode, ollamaModel }).command;
  }, [continuousMode]);

  // Picking a CLI asks where to run it: this terminal or a new tab.
  const [choice, setChoice] = useState<ProviderInfo | null>(null);
  const [target, setTarget] = useState<"current" | "new">("current");
  const currentPtyId = getActivePtyId();
  // What the active pane is running (paneBusy), "checking" until it answers.
  const [currentBusy, setCurrentBusy] = useState<string | null | "checking">("checking");
  const busyCheck = useRef(0);

  /**
   * Whether "This terminal" is a real option. A pane already running something
   * cannot take an agent: the launch command would be typed into that process's
   * stdin and discarded, while the tracker still recorded a session, so the
   * fleet showed an agent that was never started. Not offered while the check
   * is still running either.
   */
  const canUseCurrent = useCallback(
    () => currentPtyId !== null && currentBusy === null,
    [currentPtyId, currentBusy],
  );

  const launchItem = useCallback((item: ProviderInfo) => {
    // A terminal already running something can't take a new agent.
    const check = ++busyCheck.current;
    setCurrentBusy("checking");
    setTarget("new");
    setChoice(item);
    const pane = getActivePane();
    void (pane ? paneBusy(pane.id) : Promise.resolve(null)).then((busy) => {
      if (check !== busyCheck.current) return;
      setCurrentBusy(busy);
      if (busy === null) setTarget("current");
    });
  }, [getActivePane]);

  const runAgent = useCallback(async (item: ProviderInfo, where: "current" | "new") => {
    // Built before the tab is created: a launch that cannot be built should
    // not leave an empty tab behind. Either way the agent starts in the active
    // pane's folder: "This terminal" runs there, and a new tab inherits it.
    const from = getActivePane();
    const cwd = from ? usePaneCwd.getState().cwds[from.id] ?? from.initialCwd ?? undefined : undefined;
    const cmd = await buildCommand(item.id);
    if (cmd === null) return;

    const ptyId = getActivePtyId();
    let paneId: string | null = null;
    if (where === "new" || ptyId === null) {
      onClose();
      // Runs in the new tab's own shell, even if you switch tabs meanwhile.
      paneId = await runInNewTabPane(item.name, cwd, cmd);
      if (!paneId) return;
    } else {
      // Checked again at the point of typing: a disabled option can still be
      // the target (hover, then Enter), and the pane may have changed.
      const here = getActivePane();
      const busy = here ? await paneBusy(here.id) : null;
      if (busy) {
        setLaunchError(`This terminal is running ${busy}. Choose New tab.`);
        return;
      }
      // Once its shell's line editor is up: a tab still reading its rc files
      // can be picked, and a line typed then can be cut. Asked once more just
      // before typing, since a job can come to the front during that wait (an
      // rc ending in `tmux attach`). If the terminal changed or went busy by
      // then, or the write fails, nothing is typed and no session starts; the
      // picker stays open and says so, for another try.
      let busyThen: string | null = null;
      const free = async () => {
        busyThen = here ? await paneBusy(here.id) : null;
        return busyThen === null;
      };
      let typed: boolean;
      try {
        typed = await typeWhenReady(ptyId, cmd, () => getActivePtyId() === ptyId, free);
      } catch (err) {
        // Story DT1b: a connection's tab takes only what the user types or sends.
        setLaunchError(err instanceof ConnectionPaneError
          ? "This tab is signed in to another machine. Choose New tab."
          : "The agent could not be typed into this terminal; nothing was started.");
        return;
      }
      if (!typed) {
        setLaunchError(busyThen
          ? `This terminal is running ${busyThen}. Choose New tab.`
          : "The terminal changed before the agent was typed; nothing was started.");
        return;
      }
      paneId = getActivePane()?.id ?? null;
    }

    if (paneId) {
      useAgentTrackerStore.getState().startSession(paneId, item.name, tileText(item), item.id);
      // Story CT7: the tab's Code trail opens (works with Agent status off).
      noteAgentLaunch(paneId);
    }

    // The last provider used becomes the default.
    if (item.id !== defaultProvider) {
      setDefaultProvider(item.id);
    }

    onClose();
  }, [buildCommand, getActivePtyId, getActivePane, onClose, defaultProvider, setDefaultProvider]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (choice) {
      e.preventDefault();
      const k = e.key.toLowerCase();
      if (e.key === "Escape") setChoice(null);
      else if (["arrowleft", "arrowright", "arrowup", "arrowdown", "tab"].includes(k)) {
        if (canUseCurrent()) setTarget((t) => (t === "current" ? "new" : "current"));
      } else if (e.key === "Enter") runAgent(choice, target);
      else if (k === "c" && canUseCurrent()) runAgent(choice, "current");
      else if (k === "n") runAgent(choice, "new");
      return;
    }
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
      launchItem(filtered[selectedIndex]);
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
        paddingTop: "60px",
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: "580px",
          maxHeight: "580px",
          backgroundColor: "var(--bg-secondary)",
          border: "1px solid var(--border-strong)",
          borderRadius: "12px",
          boxShadow: "0 24px 80px rgba(0, 0, 0, 0.6)",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: "12px 16px",
            borderBottom: "1px solid var(--border)",
            display: "flex",
            flexDirection: "column",
            gap: "10px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="3" fill="var(--accent)" opacity="0.8" />
                <circle cx="8" cy="8" r="6" stroke="var(--accent)" strokeWidth="1.5" fill="none" opacity="0.4" />
                <circle cx="8" cy="8" r="1" fill="var(--accent)" />
              </svg>
              <span
                style={{
                  fontSize: "14px",
                  fontWeight: 600,
                  color: "var(--text-primary)",
                }}
              >
                Launch AI Agent
              </span>
            </div>
            <span style={{ fontSize: "10px", color: "var(--text-muted)", fontFamily: "monospace" }}>
              esc close
            </span>
          </div>

          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Search CLIs..."
            style={{
              width: "100%",
              backgroundColor: "var(--bg-primary)",
              border: "1px solid var(--border)",
              borderRadius: "8px",
              padding: "8px 12px",
              fontSize: "13px",
              color: "var(--text-primary)",
              outline: "none",
              fontFamily: '"JetBrains Mono", monospace',
            }}
            onFocus={(e) => {
              e.currentTarget.style.borderColor = "var(--accent)";
            }}
            onBlur={(e) => {
              e.currentTarget.style.borderColor = "var(--border)";
            }}
          />

        </div>

        {launchError && (
          <div role="alert" style={{ padding: "6px 12px", fontSize: "11px", color: "var(--red)" }}>
            {launchError}
          </div>
        )}

        {/* Continuous mode toggle */}
        <div
          style={{
            padding: "8px 16px",
            borderBottom: "1px solid var(--border)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <button
              role="switch"
              aria-checked={continuousMode}
              aria-label="Continuous mode"
              onClick={() => (continuousMode ? setContinuousMode(false) : setShowDisclaimer(true))}
              style={{
                width: "32px",
                height: "18px",
                borderRadius: "9px",
                border: "none",
                backgroundColor: continuousMode ? "var(--accent)" : "var(--bg-tertiary)",
                cursor: "pointer",
                position: "relative",
                transition: "background-color 0.2s",
              }}
            >
              <div
                style={{
                  width: "14px",
                  height: "14px",
                  borderRadius: "50%",
                  backgroundColor: "#fff",
                  position: "absolute",
                  top: "2px",
                  left: continuousMode ? "16px" : "2px",
                  transition: "left 0.2s",
                }}
              />
            </button>
            <span style={{ fontSize: "12px", color: continuousMode ? "var(--accent)" : "var(--text-secondary)", fontWeight: 500 }}>
              Continuous Mode
            </span>
            {continuousMode && (
              <span
                style={{
                  fontSize: "9px",
                  padding: "1px 6px",
                  borderRadius: "4px",
                  backgroundColor: "#ff7b7220",
                  color: "#ff7b72",
                  fontWeight: 600,
                }}
              >
                AUTONOMOUS
              </span>
            )}
          </div>
          <span style={{ fontSize: "10px", color: "var(--text-muted)", maxWidth: "200px", textAlign: "right" }}>
            {continuousMode ? "Agent runs without prompts" : "Agent waits for your input"}
          </span>
        </div>

        {/* Disclaimer modal */}
        {showDisclaimer && (
          <div
            style={{
              padding: "16px",
              margin: "8px 16px",
              borderRadius: "8px",
              backgroundColor: "#ff7b7210",
              border: "1px solid #ff7b7240",
            }}
          >
            <p style={{ fontSize: "12px", fontWeight: 600, color: "#ff7b72", marginBottom: "8px" }}>
              Continuous Mode Warning
            </p>
            <p style={{ fontSize: "11px", color: "var(--text-secondary)", lineHeight: "1.6", marginBottom: "12px" }}>
              In continuous mode, the AI agent will execute commands and make changes{" "}
              <strong>without asking for confirmation</strong>. This uses{" "}
              <code style={{ fontSize: "10px", backgroundColor: "var(--bg-tertiary)", padding: "1px 4px", borderRadius: "3px" }}>
                --dangerously-skip-permissions
              </code>{" "}
              which bypasses all safety prompts. Only use this in sandboxed or disposable environments.
              You are responsible for any changes the agent makes.
            </p>
            <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
              <button
                onClick={() => setShowDisclaimer(false)}
                style={{
                  padding: "6px 14px",
                  borderRadius: "6px",
                  fontSize: "11px",
                  fontWeight: 600,
                  border: "1px solid var(--border)",
                  backgroundColor: "var(--bg-secondary)",
                  color: "var(--text-secondary)",
                  cursor: "pointer",
                }}
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  setContinuousMode(true);
                  setShowDisclaimer(false);
                }}
                style={{
                  padding: "6px 14px",
                  borderRadius: "6px",
                  fontSize: "11px",
                  fontWeight: 600,
                  border: "1px solid #ff7b72",
                  backgroundColor: "#ff7b7220",
                  color: "#ff7b72",
                  cursor: "pointer",
                }}
              >
                I understand, enable
              </button>
            </div>
          </div>
        )}

        {/* CLI list */}
        <div ref={listRef} style={{ flex: 1, overflowY: "auto", padding: "4px 0" }}>
          {filtered.length === 0 ? (
            <div
              style={{
                padding: "20px",
                textAlign: "center",
                color: "var(--text-muted)",
                fontSize: "13px",
              }}
            >
              No matching CLIs
            </div>
          ) : (
            filtered.map((p, i) => {
              const isSelected = i === selectedIndex;
              const isInstalled = installedProviders.has(p.id);
              return (
                <div
                  key={p.id}
                  data-testid="agent-row"
                  title={isInstalled ? p.name : `${p.name} (not installed)`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "12px",
                    padding: "10px 16px",
                    cursor: "pointer",
                    backgroundColor: isSelected ? "var(--accent-subtle)" : "transparent",
                    borderLeft: isSelected ? `2px solid ${p.color}` : "2px solid transparent",
                    opacity: isInstalled ? 1 : 0.6,
                  }}
                  onMouseEnter={() => setSelectedIndex(i)}
                  onClick={() => launchItem(p)}
                >
                  <div
                    data-testid="agent-tile"
                    style={{
                      width: "32px",
                      height: "32px",
                      borderRadius: "8px",
                      backgroundColor: p.color + "20",
                      border: `1px solid ${p.color}`,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: "12px",
                      fontWeight: 700,
                      fontFamily: "monospace",
                      color: "var(--text-primary)",
                      flexShrink: 0,
                    }}
                  >
                    {tileText(p)}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <span
                      data-testid="agent-name"
                      style={{
                        fontSize: "13px",
                        fontWeight: 600,
                        color: isSelected ? "var(--text-primary)" : "var(--text-secondary)",
                      }}
                    >
                      {p.name}
                    </span>
                    <span
                      style={{
                        fontSize: "11px",
                        color: "var(--text-muted)",
                        display: "block",
                        fontFamily: "monospace",
                      }}
                    >
                      {binaryFor(p.id)}{isInstalled ? "" : " \u00B7 not installed"}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {choice && (
          <div className="agent-where" role="group" aria-label={`Where to run ${choice.name}`}>
            <span className="agent-where__title">
              Run{" "}
              <span
                data-testid="agent-where-dot"
                aria-hidden="true"
                style={{
                  display: "inline-block", width: "8px", height: "8px", borderRadius: "50%",
                  backgroundColor: choice.color, marginRight: "4px", verticalAlign: "middle",
                }}
              />
              <b style={{ color: "var(--text-primary)" }}>{choice.name}</b> in
            </span>
            <button
              className="agent-where__opt"
              aria-pressed={target === "current"}
              disabled={!canUseCurrent()}
              onMouseEnter={() => setTarget("current")}
              onClick={() => runAgent(choice, "current")}
            >
              This terminal <kbd>C</kbd>
            </button>
            <button
              className="agent-where__opt"
              aria-pressed={target === "new"}
              onMouseEnter={() => setTarget("new")}
              onClick={() => runAgent(choice, "new")}
            >
              New tab <kbd>N</kbd>
            </button>
            <button className="agent-where__back" onClick={() => { setChoice(null); inputRef.current?.focus(); }}>Back (Esc)</button>
          </div>
        )}

        {/* Footer */}
        <div
          style={{
            padding: "8px 16px",
            borderTop: "1px solid var(--border)",
            display: "flex",
            justifyContent: "space-between",
            fontSize: "11px",
            color: "var(--text-muted)",
            fontFamily: "monospace",
          }}
        >
          <div style={{ display: "flex", gap: "16px" }}>
            <span>{"\u2191\u2193"} navigate</span>
            <span>{"\u21B5"} launch</span>
            <span>esc close</span>
          </div>
          <span>
            {filtered.length} CLI{filtered.length !== 1 ? "s" : ""}
          </span>
        </div>
      </div>
    </div>
  );
}
