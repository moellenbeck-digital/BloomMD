#!/usr/bin/env bash
#
# Strict check of a Playwright run from its log (#1034, #1014; Refs #862, #1003).
#
#   scripts/ci-playwright-summary.sh LOG LABEL EXPECTED_PASSED EXPECTED_SKIPPED
#
# Why: Playwright exits 0 when cases are skipped, and also when a case passed only on a retry (CI: 2 retries). An
# exit-code-only step therefore stays green when a case silently stops running. This script reads the summary lines of the
# list reporter ("  12 passed (41s)", "  2 skipped", "  1 flaky", "  1 failed", "  1 interrupted", "  1 did not run")
# and fails unless
#   - nothing failed, was interrupted or did not run,
#   - exactly EXPECTED_SKIPPED cases were skipped (a further skip turns the step red; so does a skip that disappeared,
#     because then the comment next to the step is wrong),
#   - nothing is flaky (a case that passed only on a retry turns the step red, like in the offline file-mode step; #1049),
#   - passed + flaky == EXPECTED_PASSED (the case count is fixed).
# Playwright counts a case that passed on a retry as flaky, not as passed, hence the sum: a flaky case is not also reported
# as a missing case, and the error reads "N flaky: passed only on a retry".
#
# Missing summary lines count as 0, so an empty or truncated log fails on the case count. Prints one line with all numbers
# and appends it to the job summary ($GITHUB_STEP_SUMMARY, if set). Exit 0 = ok, 1 = check failed, 2 = bad usage.

set -euo pipefail

if [ "$#" -ne 4 ]; then
  echo "usage: $0 LOG LABEL EXPECTED_PASSED EXPECTED_SKIPPED" >&2
  exit 2
fi
log=$1; label=$2; want_passed=$3; want_skipped=$4
case "$want_passed$want_skipped" in
  *[!0-9]* | "") echo "EXPECTED_PASSED and EXPECTED_SKIPPED must be whole numbers" >&2; exit 2 ;;
esac
[ -f "$log" ] || { echo "log file not found: $log" >&2; exit 2; }

# Number from a summary line such as "  12 passed (6.5m)" or "  1 flaky"; 0 if the line is missing.
count() {
  local n
  n=$(sed -nE "s/^ +([0-9]+) $1( \\(.*\\))?\$/\\1/p" "$log" | head -n 1)
  echo "${n:-0}"
}
passed=$(count passed); flaky=$(count flaky); skipped=$(count skipped)
failed=$(count failed); interrupted=$(count interrupted); notrun=$(count "did not run")

line="$label: $passed passed, $flaky flaky, $skipped skipped, $failed failed, $interrupted interrupted, $notrun did not run (expected: $want_passed passed or flaky, $want_skipped skipped)"
echo "$line"
{
  echo "### $label"
  echo "$passed passed, $flaky flaky, $skipped skipped, $failed failed, $interrupted interrupted, $notrun did not run (expected: $want_passed passed or flaky, $want_skipped skipped)"
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"

status=0
if [ "$((failed + interrupted + notrun))" -ne 0 ]; then
  echo "::error title=$label::failed, interrupted or not run cases found ($failed failed, $interrupted interrupted, $notrun did not run)"
  status=1
fi
if [ "$skipped" -ne "$want_skipped" ]; then
  echo "::error title=$label::expected $want_skipped skipped, got $skipped; a skipped case proves nothing, so a new skip is not allowed (and a skip that is gone must be removed from the expectation)"
  status=1
fi
if [ "$((passed + flaky))" -ne "$want_passed" ]; then
  echo "::error title=$label::expected $want_passed passed, got $passed passed + $flaky flaky"
  status=1
fi
if [ "$flaky" -gt 0 ]; then
  echo "::error title=$label::$flaky flaky: passed only on a retry; inspect the first failed attempt"
  status=1
fi
exit "$status"
