---
type: story
title: "LX1: the AppImage runs on Ubuntu 26.04"
parent: ""
covers: []
after: []
assignee: ""
specialist: build
risk: medium
hitl: false
---

# LX1: the AppImage runs on Ubuntu 26.04

Status: **Draft**. The owner picked option A for ade-drill's D10 on 2026-12-10: "pick A". That option runs the drill on
24.04 and tracks 26.04 here. Risk: **medium**. The change is to the release build only, with no change to app code,
IPC or capabilities. Review: the build's quick review on the smaller model. Verification: the command in
`docs/architecture.md`, plus the release-build proof in AC2.

## Today
- `.github/workflows/release.yml` builds the Linux AppImage on `ubuntu-22.04` and `ubuntu-22.04-arm`. It bundles that
  release's libraries.
- On GitHub's `ubuntu-latest`, which is now Ubuntu 26.04, the v0.38.0 x64 AppImage aborts as it starts. This was
  seen under Xvfb in ade-drill's `terminal` drill, PR #18, job 148875259648, image ubuntu-26.04 20261207.23.1:
  ```
  /usr/lib/x86_64-linux-gnu/libcurl-gnutls.so.4: undefined symbol: nghttp2_option_set_no_rfc9113_leading_and_trailing_ws_validation
  Failed to load module: /usr/lib/x86_64-linux-gnu/gio/modules/libgiolibproxy.so
  /usr/lib/x86_64-linux-gnu/gio/modules/libdconfsettings.so: undefined symbol: g_assertion_message_cmpint
  Failed to load module: /usr/lib/x86_64-linux-gnu/gio/modules/libdconfsettings.so
  Could not create default EGL display: EGL_BAD_PARAMETER. Aborting...
  ```
- The same drill passes every check on Ubuntu 24.04 with the aarch64 AppImage, in Docker.
- **Likely cause (not proven):** the libraries the AppImage bundles from 22.04 are older than the GIO modules and
  graphics stack that 26.04 loads from the system.
- **Not yet known:** whether a real 26.04 desktop, with a GPU and Wayland, aborts the same way. The `.deb` uses the
  system's WebKitGTK and isn't affected.

## Change
- Find the cause on a 26.04 machine or runner, and fix it in the AppImage build. Candidate fixes include:
  - which libraries are bundled;
  - the AppRun environment, such as the GIO module path;
  - the build image.
- The fix must not drop 22.04 or 24.04.
- Record the cause and the fix in the design note.

## Acceptance criteria
1. `lx1_starts_on_2604`: the AppImage built by this change starts on Ubuntu 26.04 and shows its first terminal. This
   is shown by ade-drill's `terminal` drill on `ubuntu-latest` (26.04) reporting `ok` for every feature against this
   build.
2. `lx1_still_starts_on_2204_2404`: the same drill passes on `ubuntu-24.04`, and the AppImage starts on 22.04, with
   no regression on the older releases.
3. The verification command passes.

## When it ships
- ade-drill moves the `terminal` drill back to `ubuntu-latest`: `drills/matrix.json`, `.github/workflows/ci.yml` and
  `tests/run.sh`. Story D10 records the pin to 24.04.

## Not in this story
- The AppImage's AppRun sends `PYTHONHOME` and `PYTHONPATH` into every terminal pane, so `python3` fails in a pane.
  This is a separate story, found by D10 at the same time.
- macOS and Windows.
