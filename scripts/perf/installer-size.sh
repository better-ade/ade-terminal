#!/usr/bin/env bash
# Installer size (story LW1): the bytes of each installer `npm run tauri build`
# left in src-tauri/target/release/bundle (.dmg on macOS, .AppImage on Linux),
# and of the release binary. By hand; not gated in CI.
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
R=$ROOT/src-tauri/target/release
size() { wc -c < "$1" | tr -d ' '; }
found=0
for f in "$R"/bundle/dmg/*.dmg "$R"/bundle/appimage/*.AppImage; do
  [ -f "$f" ] || continue
  found=1; echo "$(size "$f") bytes  ${f#"$R"/}"
done
[ -f "$R/better-terminal" ] && echo "$(size "$R/better-terminal") bytes  better-terminal (release binary)"
[ "$found" = 1 ] || echo "no installer found: run npm run tauri build first" >&2
