import { useCallback, useEffect, useState, type ReactElement } from "react";
import { invoke } from "@tauri-apps/api/core";

/** One entry of `source_list_dir` (`.ade/context/source-tab.md`). */
export interface SourceEntry {
  name: string;
  path: string;
  isDir: boolean;
}

type Listing = { entries: SourceEntry[] } | { error: string };

const baseName = (p: string) => p.split("/").filter(Boolean).pop() || p;

/**
 * The source tab's file tree: one level at a time, read with
 * `source_list_dir` when a folder is first opened, in the order Rust sends it
 * (folders first, what `.gitignore` ignores left out). Shown flat, with
 * `aria-level`, so a click on a row is only ever that row's.
 */
export default function SourceTree({
  root,
  selected,
  onOpenFile,
}: {
  root: string;
  selected: string | null;
  onOpenFile: (path: string) => void;
}) {
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const list = useCallback((dir: string) => {
    invoke<SourceEntry[]>("source_list_dir", { path: dir })
      .then((entries) => setListings((l) => ({ ...l, [dir]: { entries } })))
      .catch((err) => setListings((l) => ({ ...l, [dir]: { error: String(err) } })));
  }, []);

  useEffect(() => { list(root); }, [root, list]);

  const toggle = (dir: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
    if (!listings[dir] && !expanded.has(dir)) list(dir);
  };

  const rows: ReactElement[] = [];
  const walk = (dir: string, level: number) => {
    const l = listings[dir];
    if (!l) return;
    if ("error" in l) {
      rows.push(
        <li key={`${dir}\0error`} role="none" className="source-tree__note" style={{ paddingLeft: `${level * 12 + 8}px` }}>
          Can't list {baseName(dir)}: {l.error}
        </li>,
      );
      return;
    }
    for (const e of l.entries) {
      const open = e.isDir && expanded.has(e.path);
      rows.push(
        <li
          key={e.path}
          role="treeitem"
          aria-label={e.name}
          aria-level={level}
          aria-expanded={e.isDir ? open : undefined}
          aria-selected={e.isDir ? undefined : e.path === selected}
          title={e.path}
          className="source-tree__row"
          style={{ paddingLeft: `${(level - 1) * 12 + 8}px` }}
          onClick={() => (e.isDir ? toggle(e.path) : onOpenFile(e.path))}
        >
          <span aria-hidden="true" className="source-tree__mark">{e.isDir ? (open ? "▾" : "▸") : ""}</span>
          {e.name}
        </li>,
      );
      if (open) walk(e.path, level + 1);
    }
  };
  walk(root, 1);

  return (
    <ul role="tree" aria-label={`Files in ${baseName(root)}`} className="source-tree">
      {rows}
    </ul>
  );
}
