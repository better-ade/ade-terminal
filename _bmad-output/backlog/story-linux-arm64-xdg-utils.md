---
type: story
title: "CT15b: the arm64 runner has xdg-open for the AppImage"
parent: ""
covers: []
after: []
assignee: ""
risk: low
hitl: false
---

# CT15b: the arm64 runner has xdg-open for the AppImage

Status: **Approved** (follows CT15, which the owner approved: "on the ade-computer, please pre-install ade-terminal as
well"). Risk: **low** (release workflow only; the arm64 row stays optional). Verification: the command in
`docs/architecture.md`, "In force"; the arm64 build itself first runs in the next release.

## Why
v0.34.0's first Linux arm64 build (release run 48029153192) compiled, then failed to bundle:

```
failed to bundle project xdg-open binary not found /usr/bin/xdg-open: No such file or directory (os error 2)
```

Tauri's AppImage bundler copies `/usr/bin/xdg-open` into the AppImage. GitHub's `ubuntu-22.04` image has `xdg-utils`;
the `ubuntu-22.04-arm` image does not. The release shipped without arm64 files, as CT15 allows.

## The change
`.github/workflows/release.yml:140-149`, "Install Linux dependencies" (both Linux rows):

```diff
             libjavascriptcoregtk-4.1-dev \
-            libdbus-1-dev
+            libdbus-1-dev \
+            xdg-utils
```

## Acceptance criteria
Test in `scripts/linuxArm64.test.ts`.
1. **ct15b_xdg_utils**: "Install Linux dependencies" installs `xdg-utils`, and the step runs on both Linux rows (CT15's
   gate, unchanged).
