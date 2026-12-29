#!/bin/bash
# Nur zur Messung (#1461), wird vor dem Merge entfernt.
# Die Fälle bis einschließlich @t1461 der Agent-Gate-Suite, Runde um Runde mit frischem Server (wie im CI),
# während alle Kerne belegt sind. Mehr als 50 Konten je Stunde lässt der Mail-Zähler sonst nicht zu.
export T1461_MAIL_LIMIT=1000
BUDGET="${T1461_BUDGET:-300}"
SKIP="Experiment|t469|t835|t743|Sync-Ticket noch unterwegs|Notiz gewechselt|Wiederherstellen, w|Wiederhergestellt, aber|gleicher Name und Titel im Ordner"
start=$(date +%s)
hogs=()
if [ "${T1461_HOGS:-1}" = 1 ]; then
  for _ in $(seq 1 "$(nproc)"); do ( while :; do :; done ) & hogs+=($!); done
fi
echo "=== t1461 Start: $(nproc) Kerne, ${#hogs[@]} Lastprozesse ==="
round=0
while [ $(( $(date +%s) - start )) -lt "$BUDGET" ]; do
  round=$((round + 1))
  playwright test --config playwright.agent-gate-t599.config.ts --grep-invert "$SKIP" 2>&1 | tee "/tmp/t1461-r$round.log"
  rename=$(grep -E "(✓|✘).*auf einen Namen aus dem Ordner umbenannt" "/tmp/t1461-r$round.log" | head -1 | grep -o -E "✓|✘")
  child=$(grep -E "(✓|✘).*@t1461" "/tmp/t1461-r$round.log" | head -1 | grep -o -E "✓|✘")
  echo "=== t1461 Runde $round nach $(( $(date +%s) - start )) s: t882-Umbenennen ${rename:-?}, @t1461 ${child:-?} ==="
done
for pid in "${hogs[@]}"; do kill "$pid" 2>/dev/null; done
echo "=== t1461 Ende nach $(( $(date +%s) - start )) s, $round Runden ==="
echo "=== t1461 Experimente ==="
playwright test --config playwright.agent-gate-t599.config.ts e2e/cross-map-save-target-t882.spec.ts --grep "Experiment" --repeat-each=3 2>&1 | tee /tmp/t1461-exp.log
echo "=== t1461 Experimente: $(grep -c '^ *✓' /tmp/t1461-exp.log) grün, $(grep -c '^ *✘' /tmp/t1461-exp.log) rot ==="
