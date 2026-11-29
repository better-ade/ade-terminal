import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Status } from "../viewer/shared";

/** What `source_search` returns (`.ade/context/source-tab.md`). */
export interface SearchHit {
  path: string;
  rel: string;
  line: number;
  text: string;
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
 */
export default function SourceSearch({
  root,
  onActive,
  onOpenHit,
}: {
  root: string;
  onActive: (active: boolean) => void;
  onOpenHit: (hit: SearchHit) => void;
}) {
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState<Shown | null>(null);
  const request = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const run = (q: string) => {
    clearTimeout(timer.current);
    const id = ++request.current;
    if (!q) {
      setShown(null);
      onActive(false);
      return;
    }
    onActive(true);
    setShown({ query: q, searching: true });
    invoke<SearchResult>("source_search", { root, query: q })
      .then((result) => { if (id === request.current) setShown({ query: q, result }); })
      .catch((err) => { if (id === request.current) setShown({ query: q, error: String(err) }); });
  };

  const clear = () => {
    setQuery("");
    run("");
  };

  return (
    <div className="source-search">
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
                {shown.result.hits.map((h, i) => (
                  <li key={`${h.path}:${h.line}:${i}`}>
                    <button type="button" className="source-search__hit" title={h.path} onClick={() => onOpenHit(h)}>
                      {`${h.rel}:${h.line}: ${h.text}`}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
