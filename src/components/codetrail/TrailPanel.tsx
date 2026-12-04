import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodeTrailTab from "./CodeTrailTab";
import PullRequests from "./PullRequests";
import type { Repo } from "../../lib/relatedRepos";
import { claimKeyboard } from "../../lib/keyboardOwner";
import { allTabPanes, useTabStore } from "../../stores/tabStore";

/**
 * Story CT7: the Code trail docked on a terminal tab's right. Lazy: it, and
 * the trail's code, load only when the trail itself shows. The list and file
 * view are CT9's and CT8's, unchanged (CodeTrailTab).
 *
 * It takes focus (`tabIndex=-1`: a click on a part that takes none focuses
 * the panel) and holds the keyboard while focus is inside, so the next key
 * stays here instead of going to the terminal (useTerminalFocusGuard).
 *
 * Story PR1: two views, Code trail | Pull requests. The trail stays mounted
 * (hidden) under Pull requests: its repositories stay registered for the
 * tab, and it reports which the session works in (`onRepos`).
 */
const NO_REPOS: Repo[] = [];

export default function TrailPanel({ tabId, folder, refused }: { tabId: string; folder?: string; refused?: boolean }) {
  const release = useRef<(() => void) | null>(null);
  const drop = () => { release.current?.(); release.current = null; };
  // A tab switch remounts the list and drops its focused node with no blur: release then too.
  useEffect(() => drop, [tabId]);
  // Story CT9: the tab's panes, whose agent sessions the trail lists. A key,
  // so a store change elsewhere doesn't restart the ledger watch.
  const paneKey = useTabStore((s) => {
    const tab = s.tabs.find((t) => t.id === tabId);
    return tab ? allTabPanes(tab).flatMap((p) => (p.ptyId === null ? [] : [p.ptyId])).join(",") : "";
  });
  const ptyIds = useMemo(() => (paneKey ? paneKey.split(",").map(Number) : []), [paneKey]);
  const [view, setView] = useState<"trail" | "prs">("trail");
  // The repositories the trail reported, with the tab they belong to: after a tab
  // switch the list waits for the new tab's report (its roots are only registered
  // for that tab), never reusing the previous tab's.
  const [reported, setReported] = useState<{ tabId: string; repos: Repo[] }>({ tabId, repos: [] });
  const onRepos = useCallback((r: Repo[]) => setReported({ tabId, repos: r }), [tabId]);
  const repos = reported.tabId === tabId ? reported.repos : NO_REPOS;
  return (
    <div
      className="ct-panel"
      tabIndex={-1}
      onFocus={() => { release.current ??= claimKeyboard("code-trail"); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) drop(); }}
    >
      {folder ? (
        <>
          <div className="ct-panel__views" role="tablist" aria-label="Right panel view">
            {([["trail", "Code trail"], ["prs", "Pull requests"]] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={view === id} className="ct-panel__view-tab" onClick={() => setView(id)}>
                {label}
              </button>
            ))}
          </div>
          <div className="ct-panel__view" hidden={view !== "trail"}>
            <CodeTrailTab key={tabId} tabId={tabId} folder={folder} ptyIds={ptyIds} onRepos={onRepos} />
          </div>
          {view === "prs" && (
            <div className="ct-panel__view">
              <PullRequests key={tabId} tabId={tabId} repos={repos} />
            </div>
          )}
        </>
      ) : refused ? (
        <p className="ct-panel__note">Code trail is off for this folder</p>
      ) : null}
    </div>
  );
}
