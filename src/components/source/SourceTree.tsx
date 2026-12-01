import { useCallback, useEffect, useState, type ReactElement } from "react";
import { invoke } from "@tauri-apps/api/core";
import ContextMenu from "../ContextMenu";
import { revealLabel, revealPath } from "../../lib/reveal";

/** One entry of `source_list_dir` (`.ade/context/source-tab.md`). */
export interface SourceEntry {
  name: string;
  path: string;
  isDir: boolean;
}

type Listing = { entries: SourceEntry[] } | { error: string };

const baseName = (p: string) => p.split("/").filter(Boolean).pop() || p;

/** A top-level node: one repository (story SV3). */
export interface RepoNode {
  root: string;
  label: string;
}

/**
 * The source tab's file tree: one level at a time, read with
 * `source_list_dir` when a folder is first opened, in the order Rust sends it
 * (folders first, what `.gitignore` ignores left out). Shown flat, with
 * `aria-level`, so a click on a row is only ever that row's.
 *
 * With `repos` (story SV3), one top-level node per repository, the first one
 * (the tab's root) open, the others read on first open; then a dimmed line
 * for each checkout `skipped` and a "+N more" line for the `overflow`.
 * Without them, the tree is the root's entries, as in SV1.
 */
export default function SourceTree({
  root,
  selected,
  onOpenFile,
  repos,
  skipped = [],
  overflow = [],
}: {
  root: string;
  selected: string | null;
  onOpenFile: (path: string) => void;
  repos?: RepoNode[];
  skipped?: string[];
  overflow?: string[];
}) {
  const [listings, setListings] = useState<Record<string, Listing>>({});
  // The root is open from the start: in SV1 it is the tree itself.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([root]));
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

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
          onContextMenu={(ev) => { ev.preventDefault(); setMenu({ x: ev.clientX, y: ev.clientY, path: e.path }); }}
        >
          <span aria-hidden="true" className="source-tree__mark">{e.isDir ? (open ? "▾" : "▸") : ""}</span>
          {e.name}
        </li>,
      );
      if (open) walk(e.path, level + 1);
    }
  };
  if (repos) {
    for (const r of repos) {
      const open = expanded.has(r.root);
      rows.push(
        <li
          key={`\0repo${r.root}`}
          role="treeitem"
          aria-label={r.label}
          aria-level={1}
          aria-expanded={open}
          title={r.root}
          className="source-tree__row source-tree__repo"
          style={{ paddingLeft: "8px" }}
          onClick={() => toggle(r.root)}
          onContextMenu={(ev) => { ev.preventDefault(); setMenu({ x: ev.clientX, y: ev.clientY, path: r.root }); }}
        >
          <span aria-hidden="true" className="source-tree__mark">{open ? "▾" : "▸"}</span>
          {r.label}
        </li>,
      );
      if (open) walk(r.root, 2);
    }
    for (const p of skipped) {
      rows.push(<li key={`\0skipped${p}`} role="none" className="source-tree__note" title={p}>not found: {p}</li>);
    }
    if (overflow.length > 0) {
      rows.push(
        <li key="\0overflow" role="none" className="source-tree__note" title={overflow.join("\n")}>
          +{overflow.length} more
        </li>,
      );
    }
  } else {
    walk(root, 1);
  }

  return (
    <>
      <ul role="tree" aria-label={`Files in ${baseName(root)}`} className="source-tree">
        {rows}
      </ul>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={closeMenu}
          items={[{ label: revealLabel(), action: () => { void revealPath(menu.path); } }]} />
      )}
    </>
  );
}
