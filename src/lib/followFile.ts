/**
 * Following one file live with `watch_file` (`.ade/context/side-panel-files.md`,
 * "Live follow"): the side panel's rules, shared with the source tab (story
 * SV1). Moved here from PreviewPanel unchanged.
 */
import { invoke, Channel } from "@tauri-apps/api/core";

/** What `watch_file` sends: only the event's kind matters, never its path. */
export interface WatchEvent {
  type: "changed" | "created" | "removed" | "error";
  path?: string;
  message?: string;
}

/**
 * The health of the panel's watch, per path, apart from the user's LIVE/STATIC
 * toggle. `stale`: a `removed` arrived, so the OS may have dropped the watch
 * and the next good read replaces it. `arming`: a `watch_file` is in flight.
 * `off`: the file is missing. `failed`: the watch could not be made or broke.
 */
export type WatchStatus = "live" | "failed" | "off" | "stale" | "arming";
export interface WatchState {
  path: string;
  status: WatchStatus;
  reason?: string;
}

export const QUIET_MS = 150;
export const MAX_WAIT_MS = 1000;
export const RECHECK_MIN_MS = 2000;
export const RECHECK_MAX_MS = 30000;

/** A read that failed because the file (or its folder) is not there. */
export function isNotFound(err: string): boolean {
  return /\(os error [23]\)|No such file|cannot find the (file|path)/i.test(err);
}

/**
 * Following one path live, while it is the panel's file and LIVE is on. One
 * `watch_file` in flight at a time: a re-arm asked for meanwhile only sets
 * `rearmAgain`, and a result whose generation is not the current one, or that
 * lands after this follow closed, is unwatched at once. The re-check backoff
 * doubles on every failed read and failed arm, and resets on a good arm.
 */
export interface Follow {
  path: string;
  closed: boolean;
  status: WatchStatus;
  gen: number;
  id: number | null;
  arming: boolean;
  rearmAgain: boolean;
  backoff: number;
  quiet?: ReturnType<typeof setTimeout>;
  maxWait?: ReturnType<typeof setTimeout>;
  recheck?: ReturnType<typeof setTimeout>;
  publish: (w: WatchState) => void;
  read: () => void;
}

function unwatchId(id: number | null) {
  invoke("unwatch_directory", { id }).catch(() => {});
}

function setStatus(f: Follow, status: WatchStatus, reason?: string) {
  f.status = status;
  f.publish({ path: f.path, status, reason });
}

function dropWatch(f: Follow) {
  if (f.id !== null) unwatchId(f.id);
  f.id = null;
}

export function arm(f: Follow) {
  if (f.closed) return;
  if (f.arming) {
    f.rearmAgain = true;
    return;
  }
  dropWatch(f);
  f.arming = true;
  const gen = ++f.gen;
  setStatus(f, "arming");
  const channel = new Channel<WatchEvent>();
  // Events of the current arm only, in flight or done; a superseded or late
  // watch is ignored.
  channel.onmessage = (event) => {
    if (!f.closed && gen === f.gen) onWatchEvent(f, event);
  };
  invoke<number>("watch_file", { path: f.path, onEvent: channel }).then(
    (id) => {
      if (f.closed || gen !== f.gen) {
        unwatchId(id);
        return;
      }
      f.arming = false;
      f.id = id;
      if (f.rearmAgain) {
        f.rearmAgain = false;
        arm(f);
        return;
      }
      f.backoff = RECHECK_MIN_MS;
      if (f.status === "arming") setStatus(f, "live");
      // A write between the last read and the watch registering is seen only
      // by reading again.
      f.read();
    },
    (err) => {
      if (f.closed || gen !== f.gen) return;
      f.arming = false;
      if (f.rearmAgain) {
        f.rearmAgain = false;
        arm(f);
        return;
      }
      setStatus(f, "failed", String(err));
      scheduleRecheck(f);
    },
  );
}

function onWatchEvent(f: Follow, event: WatchEvent) {
  if (event.type === "error") {
    setStatus(f, "failed", event.message ?? "the watch stopped");
    scheduleRecheck(f);
    return;
  }
  // The kind is not trusted (merged FSEvents flags, rename-writes): any event
  // re-reads, and the read decides. A removed may mean a dead watch.
  if (event.type === "removed" && (f.status === "live" || f.status === "arming")) setStatus(f, "stale");
  scheduleReread(f);
}

/** 150 ms after the last event, and at most 1 s after the first. */
function scheduleReread(f: Follow) {
  const fire = () => {
    clearTimeout(f.quiet);
    clearTimeout(f.maxWait);
    f.quiet = f.maxWait = undefined;
    f.read();
  };
  clearTimeout(f.quiet);
  f.quiet = setTimeout(fire, QUIET_MS);
  if (f.maxWait === undefined) f.maxWait = setTimeout(fire, MAX_WAIT_MS);
}

function scheduleRecheck(f: Follow) {
  clearTimeout(f.recheck);
  const delay = f.backoff;
  f.backoff = Math.min(f.backoff * 2, RECHECK_MAX_MS);
  f.recheck = setTimeout(() => {
    f.recheck = undefined;
    f.read();
  }, delay);
}

/** A good read: the re-check stops, and a watch that isn't sound is made again. */
export function readSucceeded(f: Follow) {
  clearTimeout(f.recheck);
  f.recheck = undefined;
  if (f.status === "stale" || f.status === "off" || f.status === "failed") arm(f);
}

/** The file is gone: drop the watch (and any arm in flight) and re-check. */
export function readNotFound(f: Follow) {
  f.gen++;
  f.arming = false;
  f.rearmAgain = false;
  dropWatch(f);
  setStatus(f, "off", "the file is missing");
  scheduleRecheck(f);
}

export function closeFollow(f: Follow) {
  f.closed = true;
  clearTimeout(f.quiet);
  clearTimeout(f.maxWait);
  clearTimeout(f.recheck);
  dropWatch(f);
}

/** A new follow of `path`, not armed yet: call `arm` to start it. */
export function newFollow(path: string, publish: (w: WatchState) => void, read: () => void): Follow {
  return {
    path,
    closed: false,
    status: "arming",
    gen: 0,
    id: null,
    arming: false,
    rearmAgain: false,
    backoff: RECHECK_MIN_MS,
    publish,
    read,
  };
}
