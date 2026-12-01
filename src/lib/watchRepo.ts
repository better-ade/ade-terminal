/**
 * A repository's live watch (story CV1's, shared with CT1's Code trail): the
 * root is watched with `watch_directory`, less `.git`, `node_modules` and what
 * `changes_ignored` lists, and `refresh` runs at most once per REFRESH_MS.
 * `onLive` says whether the watch is up; an error event or a failed watch
 * turns it off. Returns the stop function.
 */
import { invoke, Channel } from "@tauri-apps/api/core";
import { ALWAYS_EXCLUDED, REFRESH_MS, createThrottle, isWatchedChange } from "./changes";

/** What `watch_directory` sends; only the path matters here. */
interface WatchEvent {
  type: "changed" | "created" | "removed" | "error";
  path?: string;
}

export function watchRepo(root: string, refresh: () => void, onLive: (live: boolean) => void): () => void {
  let closed = false;
  let id: number | null = null;
  const throttle = createThrottle(() => { if (!closed) refresh(); }, REFRESH_MS);
  invoke<string[]>("changes_ignored", { root })
    .catch(() => [] as string[])
    .then((ignored) => {
      if (closed) return;
      const channel = new Channel<WatchEvent>();
      channel.onmessage = (event) => {
        if (closed) return;
        if (event.type === "error") onLive(false);
        else if (isWatchedChange(root, event.path, ignored)) throttle.poke();
      };
      return invoke<number>("watch_directory", {
        dir: root,
        extensions: [],
        withContent: false,
        exclude: [...ALWAYS_EXCLUDED, ...ignored],
        onEvent: channel,
      }).then((watchId) => {
        if (closed) {
          invoke("unwatch_directory", { id: watchId }).catch(() => {});
          return;
        }
        id = watchId;
        onLive(true);
        // A change between the status and the watch is seen only by asking again.
        throttle.poke();
      });
    })
    .catch(() => { if (!closed) onLive(false); });
  return () => {
    closed = true;
    throttle.cancel();
    if (id !== null) invoke("unwatch_directory", { id }).catch(() => {});
    onLive(false);
  };
}
