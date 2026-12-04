import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import PopupDialog from "../ui/PopupDialog";
import LineComments from "./LineComments";
import PromptTray from "./PromptTray";
import GhNote from "./GhNote";
import { QUOTE_MAX, type LineComment } from "../../lib/linePrompt";
import type { Marks } from "../../lib/codeTrail";
import { asPrError, diffPr, type PrError, parseDiff, repoName, REVIEW_LABEL, viewPr, type FileDiff, type Pr, type PrView } from "../../lib/pullRequests";

const CodeView = lazy(() => import("../viewer/CodeView"));

type Editor = Parameters<NonNullable<Parameters<typeof CodeView>[0]["overlay"]>>[0];

/** The diff's gutter marks: green on added lines, red on removed ones. */
function diffMarks(text: string): Marks {
  const marks: Marks = { added: [], changed: [], removedAfter: [], deleted: false };
  text.split("\n").forEach((l, i) => {
    if (l.startsWith("+")) marks.added.push([i + 1, i + 1]);
    else if (l.startsWith("-")) marks.removedAfter.push(i + 1);
  });
  return marks;
}

/** A pending comment, and the shown (diff) lines it was made on, for its gutter mark. */
type Item = { comment: LineComment; shown: [number, number] };

/**
 * Story PR1: one pull request in the CT8 dialog. Header (title, branch → base,
 * checks, review), the changed files on the left, the selected file's diff on
 * the right; the review summaries read-only; Open on GitHub. CT10's comments
 * work on the diff's lines and name the PR (`PR #97 (repo) path:41-48`, with
 * the new file's line numbers). Reads only (`pr_view`, `pr_diff`).
 */
export default function PullRequestDialog({
  tabId, root, repo, pr, onClose,
}: { tabId: string; root: string; repo: string; pr: Pr; onClose: () => void }) {
  const [view, setView] = useState<PrView | null>(null);
  const [diffs, setDiffs] = useState<Map<string, FileDiff> | null>(null);
  const [error, setError] = useState<PrError | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);

  useEffect(() => {
    let alive = true;
    Promise.all([viewPr(tabId, root, pr.number), diffPr(tabId, root, pr.number)]).then(
      ([v, d]) => {
        if (!alive) return;
        const parsed = parseDiff(d);
        setView(v);
        setDiffs(parsed);
        setSelected(v.files[0]?.path ?? parsed.keys().next().value ?? null);
      },
      (e) => { if (alive) setError(asPrError(e)); },
    );
    return () => { alive = false; };
  }, [tabId, root, pr.number]);

  const files = useMemo(() => {
    if (!view || !diffs) return [];
    const listed = view.files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions }));
    const extra = [...diffs.keys()].filter((p) => !listed.some((f) => f.path === p)).map((path) => ({ path, additions: 0, deletions: 0 }));
    return [...listed, ...extra];
  }, [view, diffs]);

  const diff = useMemo(
    () => (selected && diffs ? diffs.get(selected) ?? { text: "No changes to show", lines: [] } : null),
    [selected, diffs],
  );
  const marks = useMemo(() => (diff ? diffMarks(diff.text) : undefined), [diff]);
  const shownComments = useMemo(
    () => items.filter((i) => i.comment.path === selected).map((i) => ({ ...i.comment, start: i.shown[0], end: i.shown[1] })),
    [items, selected],
  );

  // The gutter shows the file's own line numbers, not the diff's.
  const links = useCallback((editor: Editor) => {
    const lines = diff?.lines ?? [];
    if (typeof editor.updateOptions === "function") {
      editor.updateOptions({ lineNumbers: (n: number) => lines[n - 1]?.label ?? "", lineNumbersMinChars: 5 });
    }
    return () => {};
  }, [diff]);

  const overlay = useCallback((editor: Editor) => {
    if (!selected || !diff || diff.lines.length === 0) return null;
    const onAdd = (start: number, end: number, text: string) => {
      const shown = diff.text.split("\n");
      const lines = end - start + 1 <= QUOTE_MAX ? shown.slice(start - 1, end) : [];
      const from = diff.lines[start - 1]?.at ?? start;
      const to = Math.max(from, diff.lines[end - 1]?.at ?? end);
      const comment: LineComment = { root, path: selected, repo: repoName(repo), start: from, end: to, lines, text, pr: pr.number };
      setItems((list) => [...list, { comment, shown: [start, end] }]);
    };
    return <LineComments key={selected} editor={editor} path={selected} comments={shownComments} onAdd={onAdd} />;
  }, [selected, diff, shownComments, root, repo, pr.number]);

  const head = view ?? pr;
  return (
    <PopupDialog
      title={<span title={`${repo}#${pr.number}`}>{`#${pr.number} ${pr.title}`}</span>}
      onClose={onClose}
      actions={
        <button type="button" className="ct-popup__tab" onClick={() => void openUrl(head.url)}>Open on GitHub</button>
      }
    >
      <div className="pr-dialog">
        <div className="pr-dialog__head">
          <span className="pr-dialog__branch">{`${head.branch} → ${head.base}`}</span>
          {head.checks !== "none" && <span className={`pr-row__checks pr-row__checks--${head.checks}`}>{`Checks ${head.checks}`}</span>}
          {REVIEW_LABEL[head.review] && <span>{REVIEW_LABEL[head.review]}</span>}
          {head.draft && <span>Draft</span>}
          <span>{head.author}</span>
        </div>
        {error ? (
          error.kind === "missing" || error.kind === "signed-out"
            ? <GhNote error={error} />
            : <p className="ct-panel__note">{error.message}</p>
        ) : (
          <div className="pr-dialog__body">
            <div className="pr-dialog__side">
              <ul className="pr-dialog__files" aria-label="Changed files">
                {files.map((f) => (
                  <li key={f.path}>
                    <button
                      type="button"
                      className="pr-dialog__file"
                      title={f.path}
                      aria-current={f.path === selected ? "true" : undefined}
                      onClick={() => setSelected(f.path)}
                    >
                      <span className="pr-dialog__path">{f.path}</span>
                      <span className="pr-dialog__counts">{`+${f.additions} −${f.deletions}`}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {view && view.reviews.length > 0 && (
                <section className="pr-dialog__reviews" aria-label="Reviews">
                  {view.reviews.map((r, i) => (
                    <div key={i} className="pr-review">
                      <span className="pr-review__who">{`${r.author} · ${r.state.toLowerCase().replace(/_/g, " ")}`}</span>
                      {r.body && <p className="pr-review__body">{r.body}</p>}
                    </div>
                  ))}
                </section>
              )}
            </div>
            <div className="ct-popup__code">
              {diff && selected && (
                <Suspense fallback={null}>
                  <CodeView
                    key={selected}
                    // Its own model: never the file's (an open tab's), and no language checks on diff text.
                    path={`${root}/.pr-${pr.number}/${selected}.diff`}
                    head={{ text: diff.text, size: diff.text.length, truncated: false, binary: false, lossy: false }}
                    focusOnMount={false}
                    marks={marks}
                    links={links}
                    overlay={overlay}
                  />
                </Suspense>
              )}
            </div>
          </div>
        )}
        <PromptTray comments={items.map((i) => i.comment)} withRepo={false} onClear={() => setItems([])} />
      </div>
    </PopupDialog>
  );
}
