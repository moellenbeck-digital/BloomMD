#!/bin/bash
# Nur zur Messung (#1461), wird vor dem Merge entfernt.
# Die Fälle der Agent-Gate-Suite bis einschließlich @t1461 in der Reihenfolge des roten Laufs. Jede Runde bekommt eine
# frische Datenbank, einen frischen Sync-Server und einen frischen App-Server wie ein neuer CI-Job. Ungerade Runden
# ohne, gerade Runden mit voller CPU-Last.
export T1461_MAIL_LIMIT=1000
BUDGET="${T1461_BUDGET:-780}"
SKIP="Experiment|t469|t835|t743|Sync-Ticket noch unterwegs|Notiz gewechselt|Wiederherstellen, w|Wiederhergestellt, aber|gleicher Name und Titel im Ordner"
ROOT="$(cd ../.. && pwd)"
BASE_URL="${PLAYWRIGHT_AGENT_GATE_DATABASE_URL}"
SERVER="${BASE_URL%/*}"
SYNC_DIR="${BLOOMMD_DIR:-${RUNNER_TEMP:-/tmp}/agent-gate-sync}"
SYNC_SECRET="${PLAYWRIGHT_AGENT_GATE_SYNC_SECRET}"
CAN_RESET=0
command -v psql >/dev/null && CAN_RESET=1
echo "=== t1461 Start: $(nproc) Kerne, psql: $CAN_RESET ==="

stop_sync() {
  pkill -f "src/index.ts" 2>/dev/null
  command -v fuser >/dev/null && fuser -k 4599/tcp 2>/dev/null
  for _ in $(seq 1 20); do curl -fsS http://localhost:4599/health >/dev/null 2>&1 || return 0; sleep 0.5; done
  return 1
}
fresh_stack() { # <Nr>: neue Datenbank, neuer Sync-Server
  local name="t1461_r$1"
  psql "$BASE_URL" -q -c "create database $name" || return 1
  local url="$SERVER/$name"
  DATABASE_URL="$url" bun run db:migrate >/tmp/t1461-migrate.log 2>&1 || { tail -3 /tmp/t1461-migrate.log; return 1; }
  stop_sync || { echo "Sync-Server lässt sich nicht beenden"; return 1; }
  rm -rf "$SYNC_DIR"; mkdir -p "$SYNC_DIR"
  ( cd "$ROOT" && DATABASE_URL="$url" SYNC_PORT=4599 SYNC_ALLOWED_ORIGINS=http://localhost:3599 BLOOMMD_SYNC_SECRET="$SYNC_SECRET" BLOOMMD_DIR="$SYNC_DIR" nohup bun run --cwd packages/sync start >/tmp/t1461-sync-$1.log 2>&1 & )
  for _ in $(seq 1 60); do curl -fsS http://localhost:4599/health >/dev/null 2>&1 && { export PLAYWRIGHT_AGENT_GATE_DATABASE_URL="$url"; return 0; }; sleep 1; done
  tail -5 /tmp/t1461-sync-$1.log; return 1
}

start=$(date +%s)
round=0
while [ $(( $(date +%s) - start )) -lt "$BUDGET" ]; do
  round=$((round + 1))
  fresh="alt"
  if [ "$CAN_RESET" = 1 ] && fresh_stack "$round"; then fresh="frisch"; else echo "=== t1461 Runde $round: kein frischer Stack ==="; export PLAYWRIGHT_AGENT_GATE_DATABASE_URL="$BASE_URL"; fi
  hogs=(); load="ohne Last"
  if [ $((round % 2)) = 0 ]; then
    load="mit Last"
    for _ in $(seq 1 "$(nproc)"); do ( while :; do :; done ) & hogs+=($!); done
  fi
  playwright test --config playwright.agent-gate-t599.config.ts --grep-invert "$SKIP" 2>&1 | tee "/tmp/t1461-r$round.log"
  for pid in "${hogs[@]}"; do kill "$pid" 2>/dev/null; done
  rename=$(grep -E "(✓|✘).*auf einen Namen aus dem Ordner umbenannt" "/tmp/t1461-r$round.log" | head -1 | grep -o -E "✓|✘")
  child=$(grep -E "(✓|✘).*@t1461" "/tmp/t1461-r$round.log" | head -1 | grep -o -E "✓|✘")
  echo "=== t1461 Runde $round nach $(( $(date +%s) - start )) s ($fresh, $load): t882-Umbenennen ${rename:-?}, @t1461 ${child:-?} ==="
done
echo "=== t1461 Ende nach $(( $(date +%s) - start )) s, $round Runden ==="
