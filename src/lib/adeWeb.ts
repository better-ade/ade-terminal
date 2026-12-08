import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { shellQuote } from "./shellQuote";
import { runInNewTab } from "./terminalCommands";
import { useSettingsStore } from "../stores/settingsStore";
import { useTabStore } from "../stores/tabStore";

/** The name of the tab ade web runs in (story AW1). The tab is known by its mark, `Tab.adeWeb`. */
export const ADE_WEB_TAB = "ade web";

/** What the tab says before ade web runs (story AW1). */
export const ADE_WEB_LINES = [
  "ade web: the agents' dashboard.",
  "Open the link it prints, then type the code it shows.",
  "Stop it with Ctrl-C here, or run: ade web --stop",
  "Turn this off in Settings: Start ade web when Better Terminal opens.",
];

/** Prints `ADE_WEB_LINES`, each word through the one quoter (ADR 0008). */
export const ADE_WEB_INTRO = ["printf", "%s\\n", ...ADE_WEB_LINES].map((w, i) => (i === 0 ? w : shellQuote(w))).join(" ");

/**
 * The lines, then the running page's address (`--print-link`), else a new
 * ade web that prints its link and code. Nothing opens in a browser.
 */
export const ADE_WEB_COMMAND = `${ADE_WEB_INTRO}; ade web --print-link || ade web --no-open`;

/** Whether ade is installed: check_command_exists gives its path. Any error is no. */
async function adeInstalled(): Promise<boolean> {
  try {
    const path = await invoke<string>("check_command_exists", { command: "ade" });
    return typeof path === "string" && path !== "";
  } catch {
    return false;
  }
}

/** Whether this run's ade web tab is open: the marked one, whatever a tab is named. */
const adeWebTabOpen = () => useTabStore.getState().tabs.some((t) => t.adeWeb);

/**
 * At launch, after the tabs are restored (story AW1): with `startAdeWeb` on,
 * ade installed and no ade web tab open, open one in the home folder, last and
 * behind the active tab, and run `ADE_WEB_COMMAND` there. The tab is marked
 * (`Tab.adeWeb`) and never saved, so each launch opens a fresh one. The tab
 * check is made again just before opening, so two calls at once open one tab.
 * Never rejects.
 */
export async function startAdeWebOnLaunch(): Promise<void> {
  if (!useSettingsStore.getState().startAdeWeb || adeWebTabOpen()) return;
  if (!(await adeInstalled())) return;
  // With no home known, a new shell starts in home all the same.
  const home = await homeDir().catch(() => null);
  if (!useSettingsStore.getState().startAdeWeb || adeWebTabOpen()) return;
  try {
    await runInNewTab(ADE_WEB_TAB, home || undefined, ADE_WEB_COMMAND, { focus: false, adeWeb: true });
  } catch (e) {
    console.error("ade web tab failed", e);
  }
}
