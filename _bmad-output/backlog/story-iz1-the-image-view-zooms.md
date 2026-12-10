---
type: story
title: "IZ1: the image view zooms in and out"
parent: ""
covers: []
after: []
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# IZ1: the image view zooms in and out

Status: **Draft**. The owner asked on 2026-12-10, "let's add zoom in and out", on a popped-out Preview showing a tall
screenshot fitted to the pane. Risk: **medium**. The change is front end only: no new IPC, capability or file access.
Review: the build's quick review on the smaller model. Verification: the command in `docs/architecture.md`.

Defaults the coordinator applied:
- Images get the same controls as the PDF viewer: a toolbar with `−`, the percentage, `+` and `↺` (Reset zoom). It uses
  the shared `toolbarStyle` and `toolbarButton` from `src/components/viewer/shared.ts`.
- **100% is today's view:** the image fitted to the pane. The zoom moves in steps of 25%, from 25% to 400%.
- Holding ⌘ (macOS) or Ctrl and turning the wheel zooms too. A trackpad pinch that sends a ctrl+wheel does the same. A
  plain wheel still scrolls.
- One change covers every place an image opens: file tabs, the docked Preview and the popped-out Preview. All of them
  go through `BinaryView` to `ImageView`.

## Today
- `src/components/viewer/ImageView.tsx` draws the image with `maxWidth: 100%`, `maxHeight: 100%` and
  `objectFit: contain`, inside a flex box centred on both axes. There is no way to see it any bigger.
- `src/components/viewer/PdfView.tsx` already has the zoom toolbar (lines 199 to 207). It uses `MIN_SCALE`,
  `MAX_SCALE` and `SCALE_STEP`, and `↺` is disabled at the default.

## Change
- `ImageView` gets the toolbar and a zoom state. At zoom `z`, the image is drawn at `z` times its fitted size. The
  fitted size comes from the image's natural size and the pane's size; keep it current when the pane resizes.
- When zoomed in, the image scrolls to all four edges. A flex box centred with `justify-content` or `align-items`
  clips the left and top of an overflowing child, so centre with auto margins, as PdfView does.
- A zoom from the buttons keeps the point at the centre of the view in the centre.
- Opening another file starts at 100% again.
- The ⌘/Ctrl wheel steps once per 50 px of scroll, at most one step per event, so a trackpad's small events don't race.

## Acceptance criteria (vitest, `src/components/viewer/__tests__/ImageView.test.tsx`)
1. `iz1_opens_fitted`: a new image shows `100%`, `↺` is disabled, and the image is drawn at its fitted size.
2. `iz1_buttons_zoom`: `+` shows `125%` and draws the image at 1.25 times its fitted size. `−` goes back to `100%`.
   `↺` returns to `100%` from any level.
3. `iz1_limits`: `−` is disabled at `25%` and `+` at `400%`, and neither goes past its limit.
4. `iz1_wheel_zooms`: a wheel with `ctrlKey` or `metaKey` zooms in when scrolled up and out when scrolled down, and
   prevents the default. A wheel without either key changes nothing.
5. `iz1_scrolls_to_edges`: zoomed past the pane, the scroll box's content starts at its left and top edges, so
   nothing is clipped, and a zoom keeps the centre point. The test fakes the box and image sizes.
6. `iz1_new_file_fits`: a new `path` starts at `100%`.
7. The verification command passes.

## Context store
- Nothing new.

## Not in this story
- Dragging to pan, a 1:1 (actual pixels) button, and keyboard shortcuts for zoom.
- WebKit's own pinch gesture events (`gesturechange`) on macOS. This can be a follow-up if a trackpad pinch on the Mac
  does not send ctrl+wheel.
- Images inside Markdown, and pictures in slides.
