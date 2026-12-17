import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import PopupDialog from "../ui/PopupDialog";
import { diffMarks, parseDiff, type FileDiff } from "../../lib/pullRequests";
import { relativeTime } from "../../lib/changes";
import { commitDiff, shortSha, type TaskCommitIn } from "../../lib/taskTrail";

const CodeView = lazy(() => import("../viewer/CodeView"));

type Editor = Parameters<NonNullable<Parameters<typeof CodeView>[0]["links"]>>[0];

/**
 * Story IT1: one commit in the pull request dialog's layout (`PullRequestDialog`).
 * Header: the subject, the short sha, the repository and the time. The commit's
 * files on the left, `path` selected; the selected file's diff on the right,
 * with its gutter marks and the file's own line numbers. Reads only
 * (`trail_commit_diff`).
 */
export default function CommitDialog({
  tabId, commit, path, onClose,
}: { tabId: string; commit: TaskCommitIn; path: string; onClose: () => void }) {
  const [diffs, setDiffs] = useState<Map<string, FileDiff> | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(path);

  useEffect(() => {
    let alive = true;
    commitDiff(tabId, commit.root, commit.sha).then(
      (d) => {
        if (!alive) return;
        setDiffs(parseDiff(d.diff));
        setTruncated(d.truncated);
      },
      (e) => { if (alive) setError(String(e)); },
    );
    return () => { alive = false; };
  }, [tabId, commit.root, commit.sha]);

  const diff = useMemo(
    () => (diffs ? diffs.get(selected) ?? { text: "No changes to show", lines: [] } : null),
    [selected, diffs],
  );
  const marks = useMemo(() => (diff ? diffMarks(diff.text) : undefined), [diff]);

  // The gutter shows the file's own line numbers, not the diff's.
  const links = useCallback((editor: Editor) => {
    const lines = diff?.lines ?? [];
    if (typeof editor.updateOptions === "function") {
      editor.updateOptions({ lineNumbers: (n: number) => lines[n - 1]?.label ?? "", lineNumbersMinChars: 5 });
    }
    return () => {};
  }, [diff]);

  const short = shortSha(commit.sha);
  return (
    <PopupDialog title={<span title={`${commit.repo} ${commit.sha}`}>{commit.subject}</span>} onClose={onClose}>
      <div className="pr-dialog">
        <div className="pr-dialog__head">
          <span className="pr-dialog__branch">{short}</span>
          <span>{commit.repo}</span>
          <span title={new Date(commit.when).toLocaleString()}>{relativeTime(commit.when, Date.now())}</span>
        </div>
        {truncated && <p className="ct-panel__note">Showing the first 2 MB of this commit</p>}
        {error ? (
          <p className="ct-panel__note">{error}</p>
        ) : (
          <div className="pr-dialog__body">
            <div className="pr-dialog__side">
              <ul className="pr-dialog__files" aria-label="Changed files">
                {commit.files.map((f) => (
                  <li key={f.path}>
                    <button
                      type="button"
                      className="pr-dialog__file"
                      title={f.path}
                      aria-current={f.path === selected ? "true" : undefined}
                      onClick={() => setSelected(f.path)}
                    >
                      <span className="pr-dialog__path"><bdi dir="ltr">{f.path}</bdi></span>
                      <span className="pr-dialog__counts">{f.binary ? "binary" : `+${f.added} −${f.removed}`}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            <div className="ct-popup__code">
              {diff && (
                <Suspense fallback={null}>
                  <CodeView
                    key={selected}
                    // Its own model: never the file's (an open tab's), and no language checks on diff text.
                    path={`${commit.root}/.commit-${short}/${selected}.diff`}
                    head={{ text: diff.text, size: diff.text.length, truncated: false, binary: false, lossy: false }}
                    focusOnMount={false}
                    marks={marks}
                    links={links}
                  />
                </Suspense>
              )}
            </div>
          </div>
        )}
      </div>
    </PopupDialog>
  );
}
