import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { splitPath, type ChangedFile, type Changes } from "../../lib/changes";
import type { Repo } from "../../lib/relatedRepos";
import { watchRepo } from "../../lib/watchRepo";

/** A file in a repository: its root and its repository-relative path. */
export interface TrailPick {
  root: string;
  path: string;
}

const fmt = (n: number) => n.toLocaleString("en-US");

/**
 * One repository's changed files (story CT1, `.ade/context/code-trail.md`),
 * from its own `changes_status` and kept live by its own watch, so a change in
 * one repository refreshes only its section. `onStatus` hands each answer up.
 */
function RepoSection({ repo, selected, onOpen, onStatus, onRemove }: {
  repo: Repo;
  selected: TrailPick | null;
  onOpen: (pick: TrailPick) => void;
  onStatus: (root: string, files: ChangedFile[]) => void;
  /** Only an added repository can be removed (story CT2). */
  onRemove?: (repo: Repo) => void;
}) {
  const { root } = repo;
  const [files, setFiles] = useState<ChangedFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // null until the watch answers: "not live" only once it has failed.
  const [live, setLive] = useState<boolean | null>(null);
  const [open, setOpen] = useState(true);

  useEffect(() => {
    let closed = false;
    const refresh = () => {
      invoke<Changes | null>("changes_status", { dir: root }).then(
        (data) => {
          if (closed) return;
          const next = data?.files ?? [];
          setFiles(next);
          setError(null);
          onStatus(root, next);
        },
        (err) => { if (!closed) setError(String(err)); },
      );
    };
    refresh();
    const stop = watchRepo(root, refresh, (on) => { if (!closed) setLive(on); });
    return () => {
      closed = true;
      stop();
    };
  }, [root, onStatus]);

  const list = files ?? [];
  const added = list.reduce((n, f) => n + f.added, 0);
  const removed = list.reduce((n, f) => n + f.removed, 0);
  const count = list.length === 1 ? "1 file" : `${fmt(list.length)} files`;

  return (
    <section className="ct-sec" role="region" aria-label={repo.name} title={root}>
      <button type="button" className="ct-sec__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="ct-sec__head">
          {repo.name} · {repo.branch || "no branch"} · {count} · <span className="ct-add">+{fmt(added)}</span>{" "}
          <span className="ct-del">−{fmt(removed)}</span>
        </span>
        {live === false && <span className="ct-sec__notlive">not live</span>}
      </button>
      {onRemove && (
        <button type="button" className="ct-sec__remove" aria-label={`Remove ${repo.name}`} title={`Remove ${root} from this Code trail`} onClick={() => onRemove(repo)}>✕</button>
      )}
      {open && (
        <div className="ct-sec__body">
          {error && <div className="ct-sec__note">Can't list changes: {error}</div>}
          {files && list.length === 0 && !error && <div className="ct-sec__note">no changes</div>}
          {list.map((f) => <FileRow key={f.path} root={root} file={f} selected={selected} onOpen={onOpen} />)}
        </div>
      )}
    </section>
  );
}

function FileRow({ root, file, selected, onOpen }: {
  root: string;
  file: Pick<ChangedFile, "path"> & Partial<ChangedFile>;
  selected: TrailPick | null;
  onOpen: (pick: TrailPick) => void;
}) {
  const [dir, name] = splitPath(file.path);
  const on = selected?.root === root && selected.path === file.path;
  return (
    <button
      type="button"
      className="ct-file"
      aria-current={on ? "true" : undefined}
      title={file.path}
      onClick={() => onOpen({ root, path: file.path })}
    >
      {file.status && <span className={`ct-file__st ct-st-${file.status}`}>{file.status}</span>}
      <span className="ct-file__name">{name}</span>
      <span className="ct-file__dir">{dir}</span>
      {file.added !== undefined && (
        <span className="ct-file__ct"><span className="ct-add">+{fmt(file.added)}</span> <span className="ct-del">−{fmt(file.removed ?? 0)}</span></span>
      )}
    </button>
  );
}

/**
 * Story CT1's left column, which CV4 will reuse: one section per repository
 * in order (`own` first), then the added ones with a ✕ (story CT2), "not
 * found" for a skipped checkout or an added root that no longer passes, "+N
 * more" for the overflow, then **Opened**: files visited in this tab that
 * aren't changed. `onAdd` puts "Add repository…" in the header.
 */
export default function RepoSections({
  repos, added = [], skipped, missing = [], overflow, opened, selected, onOpen, onStatus, onAdd, onRemove, onForget,
}: {
  repos: Repo[];
  added?: Repo[];
  skipped: string[];
  /** Added roots that failed re-validation, each with a ✕ to forget it. */
  missing?: string[];
  overflow: string[];
  opened: TrailPick[];
  selected: TrailPick | null;
  onOpen: (pick: TrailPick) => void;
  onStatus: (root: string, files: ChangedFile[]) => void;
  onAdd?: () => void;
  onRemove?: (repo: Repo) => void;
  onForget?: (root: string) => void;
}) {
  return (
    <div className="ct-sections">
      {onAdd && (
        <div className="ct-sections__head">
          <span className="ct-sec__title">Repositories</span>
          <button type="button" className="ct-add-repo" onClick={onAdd}>Add repository…</button>
        </div>
      )}
      {repos.map((r) => (
        <RepoSection key={r.root} repo={r} selected={selected} onOpen={onOpen} onStatus={onStatus} />
      ))}
      {added.map((r) => (
        <RepoSection key={r.root} repo={r} selected={selected} onOpen={onOpen} onStatus={onStatus} onRemove={onRemove} />
      ))}
      {skipped.map((p) => <div key={p} className="ct-sec__note" title={p}>not found: {p}</div>)}
      {missing.map((p) => (
        <div key={p} className="ct-sec__note ct-sec--missing" title={p}>
          <span>not found: {p}</span>
          {onForget && <button type="button" className="ct-sec__remove" aria-label={`Remove ${p}`} title="Forget this repository" onClick={() => onForget(p)}>✕</button>}
        </div>
      ))}
      {overflow.length > 0 && (
        <div className="ct-sec__note" title={overflow.join("\n")}>+{overflow.length} more</div>
      )}
      <section className="ct-sec" role="region" aria-label="Opened">
        <div className="ct-sec__title">Opened</div>
        {opened.length === 0
          ? <div className="ct-sec__note">Files you open that aren't changed show here.</div>
          : opened.map((p) => <FileRow key={`${p.root}\0${p.path}`} root={p.root} file={{ path: p.path }} selected={selected} onOpen={onOpen} />)}
      </section>
    </div>
  );
}
