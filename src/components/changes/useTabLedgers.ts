import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTrailSuperseded, watchSessionLedger, type SessionLedger } from "../../lib/codeTrail";
import { LEDGER_TABS_MAX } from "../../lib/changes";
import { tabLabel } from "../../lib/tabDisplay";
import { allTabPanes, useTabStore, type Tab } from "../../stores/tabStore";

/** A terminal tab whose session ledger can be followed. */
interface Target {
  tabId: string;
  folder: string;
  added: string[];
  ptyIds: number[];
}

function targetOf(tab: Tab): Target | null {
  if ((tab.type && tab.type !== "terminal") || !tab.trailFolder) return null;
  const ptyIds = allTabPanes(tab).flatMap((p) => (p.ptyId === null ? [] : [p.ptyId]));
  if (ptyIds.length === 0) return null;
  return { tabId: tab.id, folder: tab.trailFolder, added: tab.trailAdded ?? [], ptyIds };
}

/** The tabs to follow, the active one first, at most LEDGER_TABS_MAX. */
function targets(tabs: Tab[], activeId: string): Target[] {
  const active = tabs.find((t) => t.id === activeId);
  const rest = tabs.filter((t) => t.id !== activeId);
  return (active ? [active, ...rest] : rest)
    .map(targetOf)
    .filter((t): t is Target => t !== null)
    .slice(0, LEDGER_TABS_MAX);
}

export interface TabLedger {
  ledger: SessionLedger;
  /** The tab's name, as its tab shows it. */
  name: string;
}

/**
 * Story CV7: every terminal tab's session ledger (CT9's `session_ledger_watch`,
 * `.ade/context/session-ledger.md`), by tab id: the active tab's for the list,
 * the others' for "also edited by". A tab is followed once it has a trail
 * folder and a terminal; its trail is opened first (`trail_open`, as the
 * docked trail does), since the watch requires it. A pane change restarts that
 * tab's watch and keeps its last ledger until the new one answers; the panel's
 * unmount stops them all. The docked trail never shows while the Changes panel
 * does (ADR 0033), so the two never hold a tab's one watch at once.
 */
export function useTabLedgers(): Record<string, TabLedger> {
  // A key, so a store change elsewhere doesn't restart the watches.
  const key = useTabStore((s) => JSON.stringify(targets(s.tabs, s.activeTabId)));
  const names = useTabStore((s) => JSON.stringify(Object.fromEntries(s.tabs.map((t) => [t.id, tabLabel(t, t.trailFolder ?? null)]))));
  const [ledgers, setLedgers] = useState<Record<string, SessionLedger>>({});
  const running = useRef(new Map<string, { sig: string; stop: () => void }>());

  useEffect(() => {
    const want = new Map((JSON.parse(key) as Target[]).map((t) => [t.tabId, t]));
    const map = running.current;
    for (const [tabId, run] of map) {
      const next = want.get(tabId);
      if (next && JSON.stringify(next) === run.sig) continue;
      run.stop();
      map.delete(tabId);
      if (!next) setLedgers((m) => { const { [tabId]: _, ...rest } = m; return rest; });
    }
    for (const [tabId, t] of want) {
      if (map.has(tabId)) continue;
      let alive = true;
      let stopWatch: (() => void) | null = null;
      const set = (ledger: SessionLedger) => { if (alive) setLedgers((m) => ({ ...m, [tabId]: ledger })); };
      const watch = () => { if (alive) stopWatch = watchSessionLedger(tabId, t.ptyIds, set); };
      invoke("trail_open", { tabId, dir: t.folder, added: t.added }).then(
        watch,
        // Story CT5a: a newer open for this tab registered first; the trail is open.
        (e) => (isTrailSuperseded(e) ? watch() : set({ sessions: 0, repos: [], outside: 0, error: String(e) })),
      );
      map.set(tabId, { sig: JSON.stringify(t), stop: () => { alive = false; stopWatch?.(); } });
    }
  }, [key]);

  useEffect(() => () => {
    for (const run of running.current.values()) run.stop();
    running.current.clear();
  }, []);

  return useMemo(() => {
    const named = JSON.parse(names) as Record<string, string>;
    const out: Record<string, TabLedger> = {};
    for (const [tabId, ledger] of Object.entries(ledgers)) {
      if (tabId in named) out[tabId] = { ledger, name: named[tabId] };
    }
    return out;
  }, [ledgers, names]);
}
