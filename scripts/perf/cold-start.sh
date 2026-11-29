#!/usr/bin/env bash
# Cold start (story LW1): launch to the first shell prompt, median of RUNS (5).
# By hand, on a machine with a display; machine-dependent, so not gated in CI.
# The time is taken when zsh runs precmd for its first prompt, which the window
# draws as soon as the bytes arrive. macOS: needs a logged-in session.
set -u
. "$(dirname "$0")/lib.sh"
RUNS=${RUNS:-5}
times=()
for i in $(seq "$RUNS"); do
  perf_launch || exit 1
  t=$(perf_wait_prompt 60) || { perf_stop; exit 1; }
  perf_stop
  echo "run $i: ${t}s"
  times+=("$t")
  sleep 1
done
echo "cold start median of $RUNS: $(printf '%s\n' "${times[@]}" | median)s"
