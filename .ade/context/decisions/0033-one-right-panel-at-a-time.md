# 0033: One right panel at a time (amends 0009 and 0032)

- Status: Accepted (2026-12-02, owner), with story CT7 (`_bmad-output/initiative-light-db-source/CT7-session-trail-on-the-right.md`) and its mockup. The owner decided one panel at a time, and the empty message on a plain shell tab, in the CT7 plan's first review.
- Context:
  - Story CT7 docks Code trail on the right of each terminal tab, where Changes, Preview and Artifact already sit.
  - Before CT7 these three were independent `useState` flags in App and could show side by side. ADR 0009 made Preview the one read-only viewer for clicked files; ADR 0032 made its file and open state per view (F3).
  - Four panels side by side leave the terminal too narrow to use.
- Decision:
  - **The right side shows one panel at a time**: Code trail, Changes, Preview or Artifact.
  - The open flags of Changes, Preview and Artifact (and Preview's `focusRequest`) live in one store, `useRightPanelStore` (`src/lib/rightPanel.ts`). `openExclusive(panel)` opens one and closes the other two.
  - **Priority** (`rightSideView`): an open Changes, Preview or Artifact shows; otherwise the active terminal tab's trail panel (`Tab.trailPanel`). Opening one of the three only hides the trail and never writes `trailPanel`, so closing it brings the trail back. Toggling the trail on closes the three.
  - A terminal tab that has never set `trailPanel` shows the panel with the empty message; its Close dismisses it until an agent starts.
  - **Amends ADR 0009:** Preview is still the one read-only viewer for clicked files, but opening it now closes Changes and Artifact and hides the trail.
  - **Amends ADR 0032:** when F3 makes the panel's open state per view, the one-panel rule holds per view (each view shows at most one right panel).
- Consequences:
  - `usePreviewPanel` reads the store; App's Changes and Artifact flags come from it too.
  - A file click while Changes is open replaces Changes with Preview.
  - The trail's state, folder and added repositories are per terminal tab and saved with the session; its width is app-wide (`ade-trail-panel-width`).
  - Contracts: `.ade/context/code-trail.md` (the docked trail panel), `side-panel-files.md`, `changes-panel.md`, `artifact-viewer.md`.
