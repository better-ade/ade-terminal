import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Tour from "./Tour";
import { openProjectTab, pickProjectFolder } from "../lib/newTab";
import { SHOW_WELCOME_EVENT, WELCOME_TOOLS, markWelcomeDone, welcomeDone } from "../lib/welcome";

type Mode = "hidden" | "welcome" | "tour";
type Found = Record<string, boolean | undefined>;

const button = (primary: boolean): React.CSSProperties => ({
  padding: "6px 16px",
  borderRadius: "var(--radius-sm)",
  fontSize: "12px",
  fontWeight: primary ? 600 : 500,
  border: primary ? "none" : "1px solid var(--border-strong)",
  cursor: "pointer",
  backgroundColor: primary ? "var(--accent)" : "var(--bg-elevated)",
  color: primary ? "#fff" : "var(--text-secondary)",
});

/**
 * First run (story D1): a card that leads to a project and checks the tools
 * agents need, shown once instead of the Tour's first card. The palette's
 * "Show welcome and tour" opens it again. Keys act only while it has focus.
 */
export default function Welcome() {
  const [mode, setMode] = useState<Mode>(() => (welcomeDone() ? "hidden" : "welcome"));
  const [found, setFound] = useState<Found>({});
  // Only the latest run of the checks may write: an earlier one can answer late.
  const run = useRef(0);

  useEffect(() => {
    const show = () => setMode("welcome");
    window.addEventListener(SHOW_WELCOME_EVENT, show);
    return () => window.removeEventListener(SHOW_WELCOME_EVENT, show);
  }, []);

  /** Each tool through check_command_exists; an error of any kind reads as missing. */
  const check = useCallback(() => {
    const mine = ++run.current;
    setFound({});
    for (const { name } of WELCOME_TOOLS) {
      const set = (ok: boolean) => { if (run.current === mine) setFound((f) => ({ ...f, [name]: ok })); };
      invoke<string>("check_command_exists", { command: name }).then(() => set(true), () => set(false));
    }
  }, []);

  useEffect(() => {
    if (mode === "welcome") check();
  }, [mode, check]);

  // Take focus when shown, so Enter and Escape reach the card; never from a listener on the window.
  const focusOnMount = useCallback((el: HTMLDivElement | null) => el?.focus(), []);

  if (mode === "hidden") return null;
  if (mode === "tour") return <Tour onClose={() => setMode("hidden")} />;

  const close = (next: Mode = "hidden") => {
    markWelcomeDone();
    setMode(next);
  };
  const openProject = async () => {
    close();
    try {
      const picked = await pickProjectFolder();
      if (picked) await openProjectTab(picked);
    } catch (e) {
      console.error("open project failed", e);
    }
  };

  return (
    <div
      style={{ position: "fixed", inset: 0, zIndex: 2000, backgroundColor: "rgba(0, 0, 0, 0.5)" }}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div
        role="dialog"
        aria-label="Welcome"
        tabIndex={-1}
        ref={focusOnMount}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); close(); }
          // On a focused button, Enter is that button's own click.
          else if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); void openProject(); }
        }}
        style={{
          position: "absolute",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          width: "460px",
          backgroundColor: "var(--bg-secondary)",
          border: "1px solid var(--border-strong)",
          borderRadius: "var(--radius-lg)",
          boxShadow: "0 24px 80px rgba(0, 0, 0, 0.6)",
          outline: "none",
          padding: "24px",
        }}
      >
        <h3 style={{ fontSize: "17px", fontWeight: 700, color: "var(--text-primary)", marginBottom: "8px" }}>Welcome</h3>
        <p style={{ fontSize: "14px", color: "var(--text-secondary)", lineHeight: "1.6", marginBottom: "16px" }}>
          Open a project folder to start. Agents need the tools below.
        </p>

        <ul style={{ listStyle: "none", padding: 0, margin: "0 0 12px", display: "grid", gap: "8px" }}>
          {WELCOME_TOOLS.map(({ name, install, note }) => {
            const state = found[name];
            return (
              <li key={name} aria-label={name} style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", flexWrap: "wrap" }}>
                <code style={{ minWidth: "56px", color: "var(--text-primary)" }}>{name}</code>
                <span style={{ color: state ? "var(--success, #3fb950)" : state === false ? "var(--danger, #f85149)" : "var(--text-muted)" }}>
                  {state === undefined ? "checking…" : state ? "found" : "missing"}
                </span>
                {state === false && (
                  <>
                    {note && <small style={{ color: "var(--text-muted)" }}>({note})</small>}
                    <code style={{ marginLeft: "auto", fontSize: "12px", color: "var(--text-secondary)" }}>{install}</code>
                    <button
                      style={{ ...button(false), padding: "2px 8px" }}
                      aria-label={`Copy ${install}`}
                      onClick={() => { void navigator.clipboard?.writeText(install)?.catch(() => {}); }}
                    >
                      Copy
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        <p style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: "1.5", margin: "0 0 12px" }}>
          ade web: the agents' dashboard opens in its own tab; open its link and type the code.
        </p>
        <button style={{ ...button(false), marginBottom: "20px" }} onClick={check}>Check again</button>

        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
          <button style={button(false)} onClick={() => close()}>Not now</button>
          <button style={button(false)} onClick={() => close("tour")}>Take the tour</button>
          <button style={button(true)} onClick={() => void openProject()}>Open a project</button>
        </div>
      </div>
    </div>
  );
}
