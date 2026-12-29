#!/bin/bash
# Nur zur Messung (#1461), wird vor dem Merge entfernt: die ganze t882-Datei wiederholt, jede Runde mit frischem Server
# wie im CI, damit die Fälle davor den Zustand herstellen wie im roten Lauf.
rc=0
for i in $(seq 1 "${T1461_RUNDEN:-10}"); do
  echo "=== t1461 Runde $i ==="
  playwright test --config playwright.agent-gate-t599.config.ts e2e/cross-map-save-target-t882.spec.ts || { echo "=== t1461 Runde $i ROT ==="; rc=1; }
done
exit $rc
