import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Status } from "../viewer/shared";

/** What `source_search` returns (`.ade/context/source-tab.md`). */
export interface SearchHit {
  path: string;
  rel: string;
  line: number;
  text: string;
  /** The repository it was found in: `source_search_roots` only (SV3). */
  root?: string;
}

/** One repository the search can cover (story SV3). */
export interface SearchScope {
  root: string;
  name: string;
}
interface SearchResult {
  hits: SearchHit[];
  truncated: boolean;
  cancelled: boolean;
}

/** Typing searches after this pause; Enter searches at once. */
const TYPING_PAUSE_MS = 250;

type Shown = { query: string; result: SearchResult } | { query: string; error: string } | { query: string; searching: true };

/**
 * Search across the project's files with `source_search`. A new search
 * cancels the one before in Rust; here, an answer for anything but the latest
 * request is dropped. `onActive` tells the tab when results replace the tree.
 *
 * With `scopes` (story SV3), one `source_search_roots` over every repository,
 * or the one the scope menu picks; hits are grouped by repository.
 */
export default function SourceSearch({
  root,
  onActive,
  onOpenHit,
  scopes,
}: {
  root: string;
  onActive: (active: boolean) => void;
  onOpenHit: (hit: SearchHit) => void;
  scopes?: SearchScope[];
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("");
  // A scope that a reload took away falls back to All.
  const scope = scopes?.some((s) => s.root === picked) ? picked : "";
  const [shown, setShown] = useState<Shown | null>(null);
  const request = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const run = (q: string, sc = scope) => {
    clearTimeout(timer.current);
    const id = ++request.current;
    if (!q) {
      setShown(null);
      onActive(false);
      return;
    }
    onActive(true);
    setShown({ query: q, searching: true });
    const asked = scopes
      ? invoke<SearchResult>("source_search_roots", { roots: sc ? [sc] : scopes.map((s) => s.root), query: q })
      : invoke<SearchResult>("source_search", { root, query: q });
    asked
      .then((result) => { if (id === request.current) setShown({ query: q, result }); })
      .catch((err) => { if (id === request.current) setShown({ query: q, error: String(err) }); });
  };

  const clear = () => {
    setQuery("");
    run("");
  };

  const hitButton = (h: SearchHit, i: number) => (
    <li key={`${h.path}:${h.line}:${i}`}>
      <button type="button" className="source-search__hit" title={h.path} onClick={() => onOpenHit(h)}>
        {`${h.rel}:${h.line}: ${h.text}`}
      </button>
    </li>
  );

  // Hits grouped by repository, in the order of the scopes.
  const groups = (hits: SearchHit[]) => {
    const byRoot = new Map<string, SearchHit[]>();
    for (const h of hits) {
      const r = h.root ?? root;
      const list = byRoot.get(r);
      if (list) list.push(h);
      else byRoot.set(r, [h]);
    }
    const order = [...(scopes ?? []).map((s) => s.root), ...byRoot.keys()];
    return [...new Set(order)].filter((r) => byRoot.has(r)).map((r) => ({
      root: r,
      name: scopes?.find((s) => s.root === r)?.name ?? (r.split("/").pop() || r),
      hits: byRoot.get(r)!,
    }));
  };

  return (
    <div className="source-search">
      {scopes && (
        <select
          aria-label="Search scope"
          className="source-search__scope"
          value={scope}
          onChange={(e) => {
            const sc = e.target.value;
            setPicked(sc);
            if (query) run(query, sc);
          }}
        >
          <option value="">All</option>
          {scopes.map((s) => <option key={s.root} value={s.root} title={s.root}>{s.name}</option>)}
        </select>
      )}
      <input
        type="search"
        aria-label="Search in files"
        placeholder="Search in files"
        className="source-search__input"
        value={query}
        onChange={(e) => {
          const q = e.target.value;
          setQuery(q);
          clearTimeout(timer.current);
          if (!q) run("");
          else timer.current = setTimeout(() => run(q), TYPING_PAUSE_MS);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); run(query); }
          else if (e.key === "Escape" && query) { e.preventDefault(); e.stopPropagation(); clear(); }
        }}
      />
      {shown && (
        <div className="source-search__results">
          {"searching" in shown && <Status inline>Searching…</Status>}
          {"error" in shown && <Status inline>Search failed: {shown.error}</Status>}
          {"result" in shown && (
            <>
              <Status inline>
                {shown.result.truncated
                  ? `First ${shown.result.hits.length.toLocaleString("en-US")} matches shown`
                  : shown.result.hits.length === 0
                    ? "No matches"
                    : `${shown.result.hits.length} match${shown.result.hits.length === 1 ? "" : "es"}`}
              </Status>
              <ul aria-label="Search results" className="source-search__list">
                {scopes
                  ? groups(shown.result.hits).map((g) => (
                    <li key={g.root}>
                      <div className="source-search__repo" title={g.root}>{g.name}</div>
                      <ul aria-label={`Results in ${g.name}`} className="source-search__list">
                        {g.hits.map(hitButton)}
                      </ul>
                    </li>
                  ))
                  : shown.result.hits.map(hitButton)}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
