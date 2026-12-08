/**
 * Opening Connect (story DT1, `.ade/context/saved-connections.md`). New tab's
 * "Connect…" row and the palette only ask, with CONNECT_EVENT; App answers by
 * showing the Connect dialog.
 */
export const CONNECT_EVENT = "request-connect";

/** Ask App to show the Connect dialog. */
export function requestConnect() {
  window.dispatchEvent(new CustomEvent(CONNECT_EVENT));
}
