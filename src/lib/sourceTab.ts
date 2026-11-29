/**
 * Opening the source tab (story SV1, `.ade/context/source-tab.md`). The
 * palette and the new-tab dialog only ask, with OPEN_SOURCE_VIEW_EVENT; App
 * answers with `openSourceView(activeCwd)`, which finds the folder's project
 * root and opens (or focuses) that root's source tab.
 */
import { invoke } from "@tauri-apps/api/core";
import { useTabStore } from "../stores/tabStore";

export const OPEN_SOURCE_VIEW_EVENT = "open-source-view";

/** Ask App to open the source view of the active folder's project. */
export function requestSourceView() {
  window.dispatchEvent(new CustomEvent(OPEN_SOURCE_VIEW_EVENT));
}

function notify(body: string) {
  window.dispatchEvent(new CustomEvent("agent-notification", { detail: { title: "Source view", body } }));
}

export async function openSourceView(cwd: string | null): Promise<void> {
  if (!cwd) {
    notify("No folder to show: open a terminal in a project first.");
    return;
  }
  try {
    const root = await invoke<string>("project_root", { path: cwd });
    useTabStore.getState().addSourceTab(root || cwd);
  } catch (err) {
    notify(`Could not find this folder's project: ${err}`);
  }
}
