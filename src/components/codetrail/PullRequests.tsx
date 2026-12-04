import { useEffect, useState } from "react";
import PullRequestDialog from "./PullRequestDialog";
import GhNote from "./GhNote";
import type { Repo } from "../../lib/relatedRepos";
import { age, asPrError, listPrs, PR_REFRESH_MS, REVIEW_LABEL, type Pr, type PrError, type PrList } from "../../lib/pullRequests";

type Result = { list: PrList } | { error: PrError };

const CHECKS: Record<Pr["checks"], string> = { passing: "✓", failing: "✕", pending: "●", none: "" };

/**
 * Story PR1: the open pull requests of the session's repositories (`repos`:
 * CT9's ledger repositories, else the tab's folder repository), grouped by
 * repository, Mine first (the default) or All. Read through the backend's
 * `gh pr list`; refreshed on open and every 60 s while shown. A pull request
 * opens in the CT8 dialog (PullRequestDialog). Nothing here writes to GitHub.
 */
export default function PullRequests({ tabId, repos }: { tabId: string; repos: Repo[] }) {
  const [mine, setMine] = useState(true);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [open, setOpen] = useState<{ root: string; repo: string; pr: Pr } | null>(null);
  const key = repos.map((r) => r.root).join("\0");

  useEffect(() => {
    if (!key) return;
    let alive = true;
    const roots = key.split("\0");
    const load = () => {
      for (const root of roots) {
        listPrs(tabId, root).then(
          (list) => { if (alive) setResults((r) => ({ ...r, [root]: { list } })); },
          (e) => { if (alive) setResults((r) => ({ ...r, [root]: { error: asPrError(e) } })); },
        );
      }
    };
    load();
    const timer = setInterval(load, PR_REFRESH_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [tabId, key]);

  if (repos.length === 0) return <p className="ct-panel__note">No repository to list pull requests for</p>;

  const shown = repos.map((r) => ({ repo: r, result: results[r.root] }));
  const errors = shown.flatMap((s) => (s.result && "error" in s.result ? [s.result.error] : []));
  const blocking = errors.find((e) => e.kind === "missing") ?? errors.find((e) => e.kind === "signed-out");

  return (
    <div className="pr-list">
      <div className="pr-list__bar" role="radiogroup" aria-label="Whose pull requests">
        {([["Mine", true], ["All", false]] as const).map(([label, value]) => (
          <button key={label} type="button" role="radio" aria-checked={mine === value} className="pr-list__switch" onClick={() => setMine(value)}>
            {label}
          </button>
        ))}
      </div>
      {blocking ? (
        <GhNote error={blocking} />
      ) : (
        shown.map(({ repo, result }) => {
          if (!result) return <p key={repo.root} className="ct-panel__note">{repo.name}: loading…</p>;
          if ("error" in result) {
            return <p key={repo.root} className="ct-panel__note">{`${repo.name}: ${result.error.message}`}</p>;
          }
          const { list } = result;
          const prs = mine ? list.prs.filter((p) => p.mine) : list.prs;
          return (
            <section key={repo.root} className="pr-group" aria-label={list.repo}>
              <h3 className="pr-group__name">{list.repo}</h3>
              {prs.length === 0 ? (
                <p className="ct-panel__note">{mine ? "None of yours" : "No open pull requests"}</p>
              ) : (
                <ul className="pr-group__rows">
                  {prs.map((p) => (
                    <li key={p.number}>
                      <button type="button" className="pr-row" onClick={() => setOpen({ root: repo.root, repo: list.repo, pr: p })}>
                        <span className="pr-row__title">{p.title}</span>
                        <span className="pr-row__meta">
                          <span>#{p.number}</span>
                          {p.checks !== "none" && (
                            <span className={`pr-row__checks pr-row__checks--${p.checks}`} title={`Checks ${p.checks}`}>{CHECKS[p.checks]}</span>
                          )}
                          {p.draft && <span>Draft</span>}
                          {REVIEW_LABEL[p.review] && <span>{REVIEW_LABEL[p.review]}</span>}
                          <span>{p.author}</span>
                          <span>{age(p.createdAt)}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })
      )}
      {open && <PullRequestDialog tabId={tabId} root={open.root} repo={open.repo} pr={open.pr} onClose={() => setOpen(null)} />}
    </div>
  );
}
