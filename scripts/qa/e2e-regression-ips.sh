#!/usr/bin/env bash
# IP addresses of the hosts in the given URLs, one per line, sorted, without duplicates (#687).
#
# Used by .github/workflows/e2e-regression.yml: the preflight masks them in the log (`::add-mask::`), and the redact
# and issue steps resolve again and pass them to scripts/qa/e2e-regression-issues.ts as E2E_TEST_SYSTEM_IPS, so the
# artifact and the issues carry `<E2E_TEST_SYSTEM_IPS>` instead. Resolves with `getent ahosts` (Linux, as on the
# GitHub runner); without getent it prints nothing. Never prints a URL or a host name: arguments that are not URLs and
# hosts that do not resolve give no output.
#
# Usage: scripts/qa/e2e-regression-ips.sh <url> [<url> ...]
set -uo pipefail

command -v getent >/dev/null 2>&1 || exit 0

for value in "$@"; do
  value="$(printf '%s' "$value" | tr -d '[:space:]')"
  [[ "$value" == *://* ]] || continue
  hostport="${value#*://}"
  hostport="${hostport%%[/?#]*}"
  hostport="${hostport##*@}"
  if [[ "$hostport" == \[* ]]; then
    host="${hostport#\[}"
    host="${host%%\]*}"
  else
    host="${hostport%:*}"
  fi
  [[ -n "$host" ]] || continue
  getent ahosts "$host" 2>/dev/null | awk '{ print $1 }'
done | sort -u

# Resolution failures are not errors: the redaction pattern still catches every IP address.
exit 0
