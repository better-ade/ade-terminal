#!/usr/bin/env bash
# Idle memory (story LW1): resident memory with one tab open, after IDLE (30) s.
# By hand; machine-dependent, so not gated in CI. Reports the app process, its
# shell, and (macOS) the WebKit processes that appeared with it; the median of
# RUNS (3) sums. A WebKit process another app already had running is not counted.
set -u
. "$(dirname "$0")/lib.sh"
IDLE=${IDLE:-30}
webkit() { pgrep -f 'com.apple.WebKit' 2>/dev/null | sort; }
rss_kb() { ps -o rss= -p "$1" 2>/dev/null | awk '{s+=$1} END {print s+0}'; }
RUNS=${RUNS:-3}
totals=()
for i in $(seq "$RUNS"); do
  before=$(webkit)
  perf_launch || exit 1
  perf_wait_prompt 60 >/dev/null || { perf_stop; exit 1; }
  sleep "$IDLE"
  app=$(rss_kb "$APP_PID")
  kids=0; for p in $(pgrep -P "$APP_PID"); do kids=$((kids + $(rss_kb "$p"))); done
  web=0; for p in $(comm -13 <(echo "$before") <(webkit)); do web=$((web + $(rss_kb "$p"))); done
  perf_stop
  total=$(( (app + kids + web) / 1024 ))
  echo "run $i: app ${app} KB, shell ${kids} KB, webkit ${web} KB, total ${total} MB"
  totals+=("$total")
  sleep 2
done
echo "idle memory after ${IDLE}s, median of $RUNS: $(printf '%s\n' "${totals[@]}" | median) MB"
