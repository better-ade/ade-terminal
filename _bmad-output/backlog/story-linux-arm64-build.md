---
type: story
title: "CT15: the release builds Linux arm64"
parent: ""
covers: []
after: []
assignee: ""
risk: medium
hitl: false
---

# CT15: the release builds Linux arm64

Status: **Approved** (owner, 2026-12-08: "on the ade-computer, please pre-install ade-terminal as well", then "latest").
The ADE Computer on an Apple Silicon Mac is linux/arm64, and ADE has no Linux arm64 build, so the image cannot carry
it there. Risk: **medium**: it adds a build to the release and a branch to the installer; it changes no installer that
ships today. Review: the build's quick review on the smaller model. Verification: the command in
`docs/architecture.md`, unchanged.

## Today
`.github/workflows/release.yml:95-97` builds Linux on x64 only, and `docs/install.sh:64-65` refuses Linux arm64:

```
          - platform: ubuntu-22.04
            target: x86_64-unknown-linux-gnu
            label: Linux-x64
```
```
    [ "$ARCH" = "x86_64" ] || die \
      "Linux builds are x86_64 only; $ARCH is not published yet. Build from source: https://github.com/$REPO"
```

## Change
- The release's build matrix gains `ubuntu-22.04-arm`, `aarch64-unknown-linux-gnu`, `Linux-ARM64` (GitHub's arm64
  runner, free for public repos). It is `continue-on-error` for now: a failing arm64 build never holds back the other
  installers or `SHA256SUMS`, which every install checks.
- The Linux steps (packages, the `.DirIcon` check) run on both Linux rows.
- The release notes list Linux arm64.
- `docs/install.sh` on Linux `aarch64`/`arm64` picks `arm64.deb` or `aarch64.AppImage` (Tauri's names).

## Acceptance criteria (scripts/linuxArm64.test.ts)
1. **the matrix builds Linux arm64**: a row with `ubuntu-22.04-arm`, `aarch64-unknown-linux-gnu`, and it may fail
   without failing the release (`continue-on-error` from the row).
2. **every Linux step runs on both rows**: no step is gated on `matrix.platform == 'ubuntu-22.04'`; the packages and
   the `.DirIcon` check are gated on `startsWith(matrix.platform, 'ubuntu')`.
3. **the release notes list it**: the Downloads table has a Linux arm64 line.
4. **install.sh picks the arm64 AppImage**: on a faked Linux `aarch64`, `--dry-run` picks `…_aarch64.AppImage`,
   verifies it against `SHA256SUMS` and says `Linux arm64 (AppImage)`.
5. **install.sh picks the arm64 .deb**: the same with `--deb` picks `…_arm64.deb`; on x86_64 it still picks
   `…_amd64.AppImage`.

## Out of scope
The ADE Computer image (better-ade/ade-computer, its own story after this release); Windows; making the arm64 row
required.
