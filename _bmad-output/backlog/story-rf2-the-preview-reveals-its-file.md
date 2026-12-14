---
type: story
title: "RF2: the Preview reveals its file in Finder"
parent: ""
covers: []
after: [RF1]
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# RF2: the Preview reveals its file in Finder

Status: **Draft** (owner, 2026-12-10: "can we add open in finder or open explorer", on the popped-out Preview's
header). Risk: **medium**. It is front end only and reuses RF1's `revealPath`: nothing is opened or run, and there is
no new IPC or capability. Review: the build's quick review on the smaller model. Verification: the command in
`docs/architecture.md`.

Defaults the coordinator applied:
- The label is the app's existing one from `revealLabel()`: "Reveal in Finder" on macOS, "Show in Explorer" on
  Windows, "Open Containing Folder" elsewhere. The tab menu, the file browser and the palette already use it.
- The button goes in both Preview headers. Popped out, it is a text button before "Open in a tab". Docked, the panel
  is narrow, so it is an icon button, with the label as its accessible name and title.
- It reveals the file, selected in its folder, never opens it.

## Today
- `src/lib/reveal.ts` (story RF1, `.ade/context/reveal.md`) has `revealPath(path)`. It calls only `revealItemInDir`,
  and shows a toast when the path is missing or gone.
- `src/components/PreviewPanel.tsx`: the pop-out header has the badge, LIVE, refresh, "Open in a tab" and Dock. The
  docked header has LIVE, refresh, Pop out and close. The previewed file is `filePath`, the tab's `previewPath`.

## Change
- A reveal button in both headers. It calls `revealPath(filePath)` and is shown only when there is a `filePath`.
- A failed reveal shows RF1's toast and changes nothing else: the Preview stays open, popped out or docked.

## Acceptance criteria (vitest, `src/components/__tests__/PreviewReveal.test.tsx`)
1. `rf2_popout_reveals`: popped out on a file, the header has a button named "Reveal in Finder" (macOS platform).
   Clicking it calls `revealItemInDir` once with the file's path. Nothing else of the opener is called, and the
   dialog stays open.
2. `rf2_docked_reveals`: docked on a file, an icon button with the same accessible name reveals the same path.
3. `rf2_no_file_no_button`: with no previewed file, neither header shows the button.
4. `rf2_label_per_os`: on a Windows platform the button is "Show in Explorer".
5. `rf2_failure_toasts`: when `revealItemInDir` rejects, the `agent-notification` toast fires and the Preview stays
   as it was.
6. The existing Preview and RF1 tests pass unchanged (`PreviewPopOut`, `PreviewPanel*`, `revealInFinder`).

## Context store
Add one line to `.ade/context/reveal.md`: the Preview's headers are a user of `revealPath`.

## Not in this story
- Opening the file in its default app (`openPath`): RF1 rules it out.
- A reveal button anywhere else.
