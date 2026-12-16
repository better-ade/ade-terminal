import { invoke } from "@tauri-apps/api/core";
import type { Marks } from "./codeTrail";

/**
 * Story PR1 (`.ade/context/pull-requests.md`): the open pull requests of the
 * session's repositories, read through the user's own `gh`. Read-only: these
 * three commands are all the frontend can ask for, and the backend runs only
 * `gh pr list`, `gh pr view` and `gh pr diff`.
 */
export const PR_COMMANDS = ["pr_list", "pr_view", "pr_diff"] as const;

/** The list refreshes this often while the view shows. */
export const PR_REFRESH_MS = 60_000;

export interface Pr {
  number: number;
  title: string;
  author: string;
  branch: string;
  base: string;
  draft: boolean;
  /** gh's reviewDecision: APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED or "". */
  review: string;
  checks: "passing" | "failing" | "pending" | "none";
  createdAt: string;
  url: string;
  /** Authored by the signed-in user. */
  mine: boolean;
}

export interface PrList {
  /** `owner/name`. */
  repo: string;
  /** Mine first. */
  prs: Pr[];
}

export interface PrView extends Pr {
  files: { path: string; additions: number; deletions: number }[];
  reviews: { author: string; state: string; body: string }[];
}

/** What the backend refuses with: `missing` (no gh), `signed-out`, `no-remote`, `failed`. */
export interface PrError {
  kind: "missing" | "signed-out" | "no-remote" | "failed";
  message: string;
}

export const asPrError = (e: unknown): PrError =>
  e && typeof e === "object" && "kind" in e && "message" in e
    ? (e as PrError)
    : { kind: "failed", message: String(e) };

export const listPrs = (tabId: string, root: string) => invoke<PrList>("pr_list", { tabId, root });
export const viewPr = (tabId: string, root: string, number: number) => invoke<PrView>("pr_view", { tabId, root, number });
export const diffPr = (tabId: string, root: string, number: number) => invoke<string>("pr_diff", { tabId, root, number });

/** `stats-arena` of `ardata-tech/stats-arena`. */
export const repoName = (repo: string) => repo.slice(repo.lastIndexOf("/") + 1);

/** One shown line of a file's diff: its gutter label, and the new file's line a comment on it names. */
export interface DiffLine {
  label: string;
  at: number;
}

export interface FileDiff {
  text: string;
  lines: DiffLine[];
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * A unified diff (`gh pr diff`), per file: the hunks as shown (each line with
 * its `+`/`-`/space), and per shown line its gutter label (the new line's
 * number; a removed line's old number, marked −) and the new file's line a
 * comment on it names (a removed line, and a hunk head, name the next new line).
 */
export function parseDiff(diff: string): Map<string, FileDiff> {
  const files = new Map<string, FileDiff>();
  const chunks = diff.split(/^diff --git /m).slice(1);
  for (const chunk of chunks) {
    const all = chunk.split("\n");
    const head = all[0];
    let path = head.match(/ b\/(.*)$/)?.[1] ?? head;
    const start = all.findIndex((l) => l.startsWith("@@"));
    const meta = start < 0 ? all : all.slice(0, start);
    const plus = meta.find((l) => l.startsWith("+++ "));
    const minus = meta.find((l) => l.startsWith("--- "));
    if (plus && plus !== "+++ /dev/null") path = plus.slice(4).replace(/^b\//, "");
    else if (minus && minus !== "--- /dev/null") path = minus.slice(4).replace(/^a\//, "");
    if (start < 0) {
      const binary = meta.some((l) => l.startsWith("Binary files"));
      files.set(path, { text: binary ? "Binary file, not shown" : "No changes to show", lines: [] });
      continue;
    }
    const body = all.slice(start);
    while (body.length && body[body.length - 1] === "") body.pop();
    const lines: DiffLine[] = [];
    let oldNo = 0;
    let newNo = 0;
    for (const l of body) {
      const hunk = l.match(HUNK);
      if (hunk) {
        oldNo = Number(hunk[1]);
        newNo = Number(hunk[2]);
        lines.push({ label: "", at: Math.max(newNo, 1) });
      } else if (l.startsWith("+")) {
        lines.push({ label: String(newNo), at: newNo });
        newNo += 1;
      } else if (l.startsWith("-")) {
        lines.push({ label: `−${oldNo}`, at: Math.max(newNo, 1) });
        oldNo += 1;
      } else if (l.startsWith("\\")) {
        // "\ No newline at end of file"
        lines.push({ label: "", at: Math.max(newNo - 1, 1) });
      } else {
        lines.push({ label: String(newNo), at: newNo });
        oldNo += 1;
        newNo += 1;
      }
    }
    files.set(path, { text: body.join("\n"), lines });
  }
  return files;
}

/** A shown diff's gutter marks: green on added lines, red on removed ones (PR1; IT1's commit dialog too). */
export function diffMarks(text: string): Marks {
  const marks: Marks = { added: [], changed: [], removedAfter: [], deleted: false };
  text.split("\n").forEach((l, i) => {
    if (l.startsWith("+")) marks.added.push([i + 1, i + 1]);
    else if (l.startsWith("-")) marks.removedAfter.push(i + 1);
  });
  return marks;
}

/** `2h`, `3d`: how long ago `iso` was. */
export function age(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const m = Math.max(0, Math.floor((now - t) / 60_000));
  if (m < 60) return `${m}m`;
  const hours = Math.floor(m / 60);
  if (hours < 24) return `${hours}h`;
  const d = Math.floor(hours / 24);
  return d < 60 ? `${d}d` : `${Math.floor(d / 30)}mo`;
}

export const REVIEW_LABEL: Record<string, string> = {
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes requested",
  REVIEW_REQUIRED: "Review required",
};
