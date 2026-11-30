// Story AV1: which terminal links open in the Artifact panel. Kept tiny: it is
// in the startup graph (useTerminal), the panel itself is loaded lazily.
import { openUrl } from "@tauri-apps/plugin-opener";

/** The window event that asks App to open the Artifact panel on `detail.url`. */
export const OPEN_ARTIFACT_EVENT = "open-artifact";

/**
 * A `https://claude.ai/artifact/<id>[/…]` link (or `www.claude.ai`): https, the
 * default port, no user info, a whole host. Mirrors `is_artifact_url` in
 * `src-tauri/src/artifact.rs`, which checks it again.
 */
export function isArtifactUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "") return false;
  if (u.hostname !== "claude.ai" && u.hostname !== "www.claude.ai") return false;
  const segs = u.pathname.split("/");
  return segs[1] === "artifact" && /^[A-Za-z0-9_-]+$/.test(segs[2] ?? "");
}

let host = false;

/** App (the main window) says it shows the panel; detached windows do not. */
export function setArtifactHost(on: boolean): void {
  host = on;
}

/** A terminal link: an artifact goes to the panel, anything else to the browser. */
export function openLink(uri: string): void {
  if (host && isArtifactUrl(uri)) {
    window.dispatchEvent(new CustomEvent(OPEN_ARTIFACT_EVENT, { detail: { url: uri } }));
    return;
  }
  openUrl(uri).catch(() => {});
}
