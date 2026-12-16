#!/usr/bin/env bash
# #861 Eingabesperre: Messung. Aufruf: bash scripts/spike-861/messen.sh main | prototyp
# main     = Testdateien aus PR #1073 (dd4f466) unveraendert gegen SyncProvider.ts von origin/main (b170aca)
# prototyp = angepasste Testdateien in diesem Ordner gegen den SyncProvider.ts dieses Branches
set -euo pipefail
cd "$(dirname "$0")/../.."
art="${1:?main oder prototyp}"
aus="scripts/spike-861/.ergebnis/$art"
rm -rf "$aus"; mkdir -p "$aus"
if [ "$art" = main ]; then
  git cat-file -e dd4f466 2>/dev/null || git fetch origin ticket/861-unbestaetigte-eingaben
  kopie=packages/ui/src/sync/SyncProvider.main861.ts
  tmp=scripts/spike-861/.main-tests
  trap 'rm -rf "$kopie" "$tmp"' EXIT
  git show b170aca:packages/ui/src/sync/SyncProvider.ts > "$kopie"
  mkdir -p "$tmp"
  for f in first-sync-edits unconfirmed-edits; do
    git show "dd4f466:tests/integration/$f.integration.test.ts" \
      | sed 's#"../../packages/ui/src/sync/SyncProvider"#"../../../packages/ui/src/sync/SyncProvider.main861"#; s#"\.\./\.\./packages/#"../../../packages/#' > "$tmp/$f.test.ts"
  done
  dir="$tmp"
else
  dir=scripts/spike-861
fi
for lauf in 1 2 3; do
  for f in first-sync-edits unconfirmed-edits; do
    bun test "./$dir/$f.test.ts" --reporter=junit --reporter-outfile="$aus/$f-$lauf.xml" > "$aus/$f-$lauf.log" 2>&1 || true
    echo "$art Lauf $lauf $f: $(grep -E '^ *[0-9]+ (pass|fail)' "$aus/$f-$lauf.log" | tr '\n' ' ')"
  done
done
