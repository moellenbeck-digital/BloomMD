#!/bin/bash
# Nur zur Messung (#1461), wird vor dem Merge entfernt. Mehr als 50 Konten je Stunde lässt der Mail-Zähler nicht zu.
export T1461_MAIL_LIMIT=1000
G="t1461|auf einen Namen aus dem Ordner umbenannt"
run() { # <Name> <CPU-Bremse> <Wiederholungen>
  echo "=== t1461 Messung $1: Bremse $2, Wiederholungen $3 ==="
  T1461_CPU=$2 playwright test --config playwright.agent-gate-t599.config.ts e2e/cross-map-save-target-t882.spec.ts --grep "$G" --repeat-each="$3" 2>&1 | tee "/tmp/t1461-$1.log"
  echo "=== t1461 Ergebnis $1: $(grep -c '^ *✓' /tmp/t1461-$1.log) grün, $(grep -c '^ *✘' /tmp/t1461-$1.log) rot ==="
}
run ohne 1 10
run bremse6 6 25
