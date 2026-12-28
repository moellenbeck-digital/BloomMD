#!/usr/bin/env bash
#
# Gate over the parts of a split CI job (the job `full-e2e` in .github/workflows/ci.yml).
#
#   scripts/ci-require-success.sh NAME=RESULT...
#
# Exit 0 only if every RESULT is exactly "success". "failure", "cancelled", "skipped", an empty or an unknown value are
# red: a part that did not run proves nothing. Exit 1 = a part is not green, 2 = bad usage (no argument, no "=").

set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: $0 NAME=RESULT..." >&2
  exit 2
fi

status=0
for entry in "$@"; do
  case "$entry" in
    ?*=*) ;;
    *) echo "not NAME=RESULT: $entry" >&2; exit 2 ;;
  esac
  name=${entry%%=*}; result=${entry#*=}
  echo "$name: ${result:-<empty>}"
  if [ "$result" != "success" ]; then
    echo "::error title=full-e2e::part $name is ${result:-<empty>}, not success"
    status=1
  fi
done
exit "$status"
