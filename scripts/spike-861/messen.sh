#!/usr/bin/env bash
# #861 Eingabesperre: Messung. Aufruf: bash scripts/spike-861/messen.sh main | prototyp | kontrolle
# main     = Testdateien aus PR #1073 (dd4f466) unveraendert gegen SyncProvider.ts von origin/main (b170aca)
# prototyp = angepasste Testdateien in diesem Ordner gegen den SyncProvider.ts dieses Branches
# kontrolle = unveraenderte Testdateien (Eingabe wartet nicht) gegen den SyncProvider.ts dieses Branches
# Auswertung nach main und prototyp: bun scripts/spike-861/auswerten.ts
set -euo pipefail
cd "$(dirname "$0")/../.."
art="${1:?main, prototyp oder kontrolle}"
aus="scripts/spike-861/.ergebnis/$art"
rm -rf "$aus"; mkdir -p "$aus"
dateien="first-sync-edits unconfirmed-edits eigene"
if [ "$art" = prototyp ]; then
  dir=scripts/spike-861
else
  git cat-file -e dd4f466 2>/dev/null || git fetch origin ticket/861-unbestaetigte-eingaben
  kopie=packages/ui/src/sync/SyncProvider.main861.ts
  dir="scripts/spike-861/.tmp-$art"
  trap 'rm -rf "$dir"; [ "$art" != main ] || rm -f "$kopie"' EXIT
  mkdir -p "$dir"
  ziel=SyncProvider
  if [ "$art" = main ]; then
    git show b170aca:packages/ui/src/sync/SyncProvider.ts > "$kopie"
    ziel=SyncProvider.main861
  fi
  pfade="s#/sync/SyncProvider\"#/sync/$ziel\"#; s#\"\.\./\.\./packages/#\"../../../packages/#"
  for f in first-sync-edits unconfirmed-edits; do
    git show "dd4f466:tests/integration/$f.integration.test.ts" | sed "$pfade" > "$dir/$f.test.ts"
  done
  sed "$pfade; s#\"\./whenEditable\"#\"../whenEditable\"#" scripts/spike-861/eigene.test.ts > "$dir/eigene.test.ts"
fi
for lauf in 1 2 3; do
  for f in $dateien; do
    bun test "./$dir/$f.test.ts" --reporter=junit --reporter-outfile="$aus/$f-$lauf.xml" > "$aus/$f-$lauf.log" 2>&1 || true
    echo "$art Lauf $lauf $f: $(grep -E '^ *[0-9]+ (pass|fail)' "$aus/$f-$lauf.log" | tr '\n' ' ')"
  done
done
