/**
 * The repositories a folder's ACCESS.md names (`related_repos`, story SV3,
 * `.ade/context/source-tab.md`). Shared with CV4, which reuses it unchanged.
 */
export interface Repo {
  root: string;
  name: string;
  branch: string;
}

export interface RelatedRepos {
  /** The folder's own repository, or null when it isn't in one. */
  own: Repo | null;
  /** At most 12, in table order, never the own repository. */
  repos: Repo[];
  /** Checkouts that are missing or aren't git repositories. */
  skipped: string[];
  /** Repositories past the cap: shown as "+N more", not searched. */
  overflow: string[];
}

/** The root in `roots` that holds `path` (the longest match), or null. */
export function containingRoot(path: string, roots: readonly string[]): string | null {
  let best: string | null = null;
  for (const r of roots) {
    if ((path === r || path.startsWith(`${r}/`)) && (best === null || r.length > best.length)) best = r;
  }
  return best;
}
