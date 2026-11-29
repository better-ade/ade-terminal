# Shared by the by-hand perf scripts (story LW1). Source it; not run on its own.
# Each run launches the release binary with a throw-away HOME, so it never reads
# or writes the real ~/.claude, ~/.ade or the app's saved tabs, and with zsh
# whose .zshrc writes the time of the first prompt to a marker file.

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
BIN=${BIN:-$ROOT/src-tauri/target/release/better-terminal}

now() { perl -MTime::HiRes=time -e 'printf "%.3f\n", time'; }

# perf_launch: starts the app in a fresh HOME; sets APP_PID, PERF_HOME, MARKER, T0.
perf_launch() {
  [ -x "$BIN" ] || { echo "no release binary at $BIN (run: npx tauri build --no-bundle)" >&2; return 1; }
  PERF_HOME=$(mktemp -d "${TMPDIR:-/tmp}/ade-perf.XXXXXX")
  MARKER=$PERF_HOME/first-prompt
  cat > "$PERF_HOME/.zshrc" <<RC
zmodload zsh/datetime
_ade_perf_mark() { [ -e "$MARKER" ] || print -r -- \$EPOCHREALTIME > "$MARKER"; }
precmd_functions+=(_ade_perf_mark)
RC
  T0=$(now)
  HOME=$PERF_HOME SHELL=/bin/zsh "$BIN" >"$PERF_HOME/app.out" 2>&1 &
  APP_PID=$!
}

# perf_wait_prompt [timeout_s]: waits for the first prompt; prints seconds since launch.
perf_wait_prompt() {
  local limit=${1:-60} start
  start=$(now)
  while [ ! -s "$MARKER" ]; do
    kill -0 "$APP_PID" 2>/dev/null || { echo "app exited (see $PERF_HOME/app.out)" >&2; return 1; }
    if perl -e "exit(($(now) - $start > $limit) ? 0 : 1)"; then echo "no prompt within ${limit}s" >&2; return 1; fi
    perl -e 'select(undef,undef,undef,0.02)'
  done
  perl -e "printf \"%.3f\n\", $(cat "$MARKER") - $T0"
}

perf_stop() {
  pkill -P "$APP_PID" 2>/dev/null
  kill "$APP_PID" 2>/dev/null
  wait "$APP_PID" 2>/dev/null
  rm -rf "$PERF_HOME"
}

median() { sort -n | awk '{a[NR]=$1} END {print (NR%2) ? a[(NR+1)/2] : (a[NR/2]+a[NR/2+1])/2}'; }
