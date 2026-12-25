#!/bin/zsh
# Restarts the engine only when no job is live, so a restart never kills a run mid-work
# (three Claude runs died to restarts in November, one with a finished change in inspection).
# Waits up to MAX_WAIT seconds (default 2 hours), checking every 30 s. --now skips the wait.
# While it waits the engine drains (POST /api/drain): no new run or audit starts, so a busy night still
# reaches a quiet moment. The fresh engine clears the drain at startup; if the wait gives up, this clears it.
# The drain lifts itself after 3 hours in any case, so a script killed part way cannot leave the city idle.
set -u
PORT=${PALIMPSEST_PORT:-4770}
MAX_WAIT=${MAX_WAIT:-7200}
live() {
  # Runs actually under way, and audits under way (a restart kills an audit too): not ended, not parked on a PR that waits for him (stage waiting), and not
  # a change waiting for a reviewer (stage awaiting-reviewer, which holds no slot and survives a restart).
  # Awarded jobs and queued audits have not started, survive a restart, and never start while the engine drains.
  sqlite3 -readonly "$HOME/Library/Application Support/Palimpsest/palimpsest.db" \
    "SELECT (SELECT COUNT(*) FROM runs WHERE json_extract(json, '$.endedAt') IS NULL AND json_extract(json, '$.stage') NOT IN ('waiting', 'awaiting-reviewer'))
          + (SELECT COUNT(*) FROM audits WHERE json_extract(json, '$.status') IN ('preparing', 'installing', 'reading'))" 2>/dev/null || echo -1
}
drain() {
  # POST /api/drain { on: true|false }. A failed call is only reported: the wait goes on as before.
  curl -s -m5 -X POST -H 'x-palimpsest: 1' -H 'content-type: application/json' \
    -d "{\"on\":$1}" "127.0.0.1:$PORT/api/drain" >/dev/null || echo "could not set the drain to $1"
}
if [[ "${1:-}" != "--now" ]]; then
  drain true
  waited=0
  while true; do
    n=$(live)
    # Two quiet readings 15 s apart, so a job awarded between the check and the restart is not cut off.
    if [[ "$n" == "0" ]]; then sleep 15; n=$(live); [[ "$n" == "0" ]] && break; fi
    if (( waited >= MAX_WAIT )); then
      drain false
      echo "still $n run(s) under way after ${MAX_WAIT}s; not restarting"; exit 1
    fi
    echo "$n run(s) under way; waiting"
    sleep 30; waited=$((waited + 30))
  done
fi
launchctl kickstart -k "gui/$(id -u)/com.palimpsest.engine"
# 120 tries (Dec 25): a start that morning took about three minutes, past the two the script waited
for i in {1..120}; do
  curl -s -m3 "127.0.0.1:$PORT/api/health" | grep -q '"ok":true' && { echo "engine up"; exit 0; }
  sleep 3
done
echo "engine did not come back within 6 minutes"; exit 1
