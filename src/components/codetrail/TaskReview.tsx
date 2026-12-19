import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import PopupDialog from "../ui/PopupDialog";
import { detectLanguage } from "../editor/detectLanguage";
import { diffMarks, parseDiff, type FileDiff } from "../../lib/pullRequests";
import { readJson } from "../../lib/storage";
import {
  commitDiff, reviewKey, shortSha, taskFiles, TASK_REVIEWED_KEY,
  type Task, type TaskFileIn,
} from "../../lib/taskTrail";

const CodeView = lazy(() => import("../viewer/CodeView"));

type Editor = Parameters<NonNullable<Parameters<typeof CodeView>[0]["links"]>>[0];

/** A commit's patch, fetched once per open dialog: its files' diffs, or why it failed. */
type Patch = { diffs: Map<string, FileDiff>; truncated: boolean } | { error: string };

const errorText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
const commitKey = (root: string, sha: string) => `${root}\0${sha}`;
const fileKey = (f: TaskFileIn) => `${f.root}\0${f.path}`;

/** The ticks as stored: a list of `reviewKey`s; anything else counts as none. */
function readTicks(): Set<string> {
  const v = readJson<unknown>(TASK_REVIEWED_KEY, []);
  return new Set(Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : []);
}

/**
 * The file's part of each of its commits, oldest first, as one text: a line
 * with the commit's short sha and subject, then its diff (or why there is
 * none), a blank line between parts. With each line's gutter label (the
 * file's own line numbers). Null until every patch it needs has come.
 */
function partsText(file: TaskFileIn, patches: ReadonlyMap<string, Patch>): { text: string; labels: string[] } | null {
  const lines: string[] = [];
  const labels: string[] = [];
  const add = (line: string, label = "") => {
    lines.push(line);
    labels.push(label);
  };
  for (const [i, part] of file.commits.entries()) {
    const short = shortSha(part.commit.sha);
    if (i > 0) add("");
    add(`${short} ${part.commit.subject}`);
    if (part.binary) {
      add("Binary file");
      continue;
    }
    const got = patches.get(commitKey(part.commit.root, part.commit.sha));
    if (!got) return null;
    if ("error" in got) {
      add(`Can't load ${short}: ${got.error}`);
      continue;
    }
    if (got.truncated) add("Showing the first 2 MB of this commit");
    const diff = got.diffs.get(part.path);
    if (diff) diff.text.split("\n").forEach((l, n) => add(l, diff.lines[n]?.label ?? ""));
    else if (!got.truncated) add("No changes to show");
  }
  return { text: lines.join("\n"), labels };
}

/**
 * Story TT1 (`.ade/context/code-trail.md`, "Task trail"): a review of every
 * file a task changed, in `CommitDialog`'s layout. The task's files on the
 * left (`taskFiles`), each with +/− and a "reviewed" tick; the selected file's
 * part of each of its commits on the right, oldest first. Each commit's patch
 * is fetched once per open dialog (`trail_commit_diff`). The ticks are
 * app-wide (`TASK_REVIEWED_KEY`), keyed by the file's newest commit in the
 * task, so a new commit to the file clears its tick. Reads only.
 */
export default function TaskReview({ tabId, task, onClose }: { tabId: string; task: Task; onClose: () => void }) {
  const files = useMemo(() => taskFiles(task), [task]);
  const [selected, setSelected] = useState<string | null>(null);
  const found = files.findIndex((f) => fileKey(f) === selected);
  const index = found < 0 ? 0 : found;
  const file: TaskFileIn | undefined = files[index];
  const [ticks, setTicks] = useState(readTicks);
  const [patches, setPatches] = useState<ReadonlyMap<string, Patch>>(() => new Map());
  const asked = useRef(new Set<string>());
  const alive = useRef(true);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  // The list has the keyboard from the start.
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, []);

  useEffect(() => {
    (list.current?.children[index] as HTMLElement | undefined)?.scrollIntoView?.({ block: "nearest" });
  }, [index]);

  // The selected file's patches; a commit's is asked once per open dialog.
  useEffect(() => {
    if (!file) return;
    for (const part of file.commits) {
      if (part.binary) continue;
      const { root, sha } = part.commit;
      const key = commitKey(root, sha);
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      commitDiff(tabId, root, sha).then(
        (d) => { if (alive.current) setPatches((m) => new Map(m).set(key, { diffs: parseDiff(d.diff), truncated: d.truncated })); },
        (e) => { if (alive.current) setPatches((m) => new Map(m).set(key, { error: errorText(e) })); },
      );
    }
  }, [file, tabId]);

  const shown = useMemo(() => (file ? partsText(file, patches) : null), [file, patches]);
  const marks = useMemo(() => (shown ? diffMarks(shown.text) : undefined), [shown]);
  // The gutter shows each part's own line numbers, not the text's.
  const links = useCallback((editor: Editor) => {
    const labels = shown?.labels ?? [];
    if (typeof editor.updateOptions === "function") {
      editor.updateOptions({ lineNumbers: (n: number) => labels[n - 1] ?? "", lineNumbersMinChars: 5 });
    }
    return () => {};
  }, [shown]);

  // Read fresh before each change, so another window's ticks are kept.
  const setTick = (f: TaskFileIn, on: boolean) => {
    const next = readTicks();
    if (on) next.add(reviewKey(f));
    else next.delete(reviewKey(f));
    setTicks(next);
    try { localStorage.setItem(TASK_REVIEWED_KEY, JSON.stringify([...next])); } catch { /* not remembered */ }
  };

  const select = (i: number, focus = false) => {
    const f = files[i];
    if (!f) return;
    setSelected(fileKey(f));
    if (focus) (list.current?.children[i] as HTMLElement | undefined)?.focus();
  };

  // ↑ ↓ move the selection; the ends stop.
  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const to = e.key === "ArrowDown" ? index + 1 : e.key === "ArrowUp" ? index - 1 : null;
    if (to === null) return;
    e.preventDefault();
    e.stopPropagation();
    select(to, true);
  };

  const reviewed = files.filter((f) => ticks.has(reviewKey(f))).length;
  const many = task.repos.length > 1;
  const newest = file ? shortSha(file.commits[file.commits.length - 1].commit.sha) : "";
  return (
    <PopupDialog
      title={
        <span className="tr-title" title={task.title}>
          {task.story && <><span className="it-badge">{task.story}</span>{" "}</>}
          <span>{task.title}</span>
        </span>
      }
      onClose={onClose}
    >
      <div className="pr-dialog">
        <div className="pr-dialog__head">
          <span>{task.repos.map((r) => r.name).join(", ")}</span>
          <span>{files.length === 1 ? "1 file" : `${files.length} files`}</span>
          <span>{`${reviewed} of ${files.length} reviewed`}</span>
          <span className="tr-nav">
            <button type="button" className="tr-btn" disabled={index <= 0} onClick={() => select(index - 1)}>Previous</button>
            <button type="button" className="tr-btn" disabled={index >= files.length - 1} onClick={() => select(index + 1)}>Next</button>
            <button
              type="button"
              className="tr-btn"
              disabled={!file}
              onClick={() => {
                if (!file) return;
                setTick(file, true);
                select(index + 1);
              }}
            >
              Reviewed and next
            </button>
          </span>
        </div>
        <div className="pr-dialog__body">
          <div className="pr-dialog__side">
            <ul ref={list} className="pr-dialog__files" role="listbox" aria-label="Task files" onKeyDown={onKey}>
              {files.map((f, i) => (
                <li
                  key={fileKey(f)}
                  role="option"
                  aria-selected={i === index}
                  tabIndex={i === index ? 0 : -1}
                  className="pr-dialog__file tr-file"
                  title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                  onClick={() => select(i)}
                >
                  <input
                    type="checkbox"
                    className="tr-file__tick"
                    aria-label="Reviewed"
                    title="Reviewed"
                    checked={ticks.has(reviewKey(f))}
                    onChange={(e) => setTick(f, e.currentTarget.checked)}
                    onClick={(e) => e.stopPropagation()}
                  />
                  <span className="pr-dialog__path tr-file__path"><bdi dir="ltr">{f.path}</bdi></span>
                  {many && <span className="it-repo">{f.repo}</span>}
                  <span className="pr-dialog__counts">{f.binary ? "binary" : `+${f.added} −${f.removed}`}</span>
                </li>
              ))}
            </ul>
            {files.length === 0 && <p className="ct-panel__note">No files changed</p>}
          </div>
          <div className="ct-popup__code">
            {file && shown && (
              <Suspense fallback={null}>
                <CodeView
                  key={reviewKey(file)}
                  // Its own model: never the file's (an open tab's). Story DH1: coloured as the
                  // file's language, by its path only (never a `#!` in the diff text).
                  path={`${file.root}/.task-${newest}/${file.path}.diff`}
                  language={detectLanguage(file.path)}
                  head={{ text: shown.text, size: shown.text.length, truncated: false, binary: false, lossy: false }}
                  focusOnMount={false}
                  marks={marks}
                  links={links}
                />
              </Suspense>
            )}
          </div>
        </div>
      </div>
    </PopupDialog>
  );
}
