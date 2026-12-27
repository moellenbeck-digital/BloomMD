#!/usr/bin/env bash
# E2E regression (#687): every Playwright case marked @t<nr> against a running test system, a redacted report and one
# `bug` issue per red case (rule and leak guard: scripts/qa/e2e-regression-issues.ts).
#
# Entry point for the nightly CronJob in the cluster, which runs inside the cluster against the internal test system
# (set up GitOps-side, not in this repository). Needs no GitHub Actions: no `::add-mask::`, no $GITHUB_* files. The
# container log stays internal; the only thing that becomes public is the redacted issue text.
# Docs: apps/app/e2e/README.md, "Nächtliche Regression gegen das Testsystem".
#
# Tested stand (#1245): the specs that run are those of the stand the test system runs, not those of main. Before the
# suite the script reads `<PLAYWRIGHT_BASE_URL>/api/version` (getBuildInfo: gitSha, gitTag). When the own checkout is not
# at that SHA, it makes a temporary git worktree of the deployed SHA (or tag), runs `bun install --frozen-lockfile` there
# and starts the suite from it; the worktree is removed at the end. Redaction, leak guard and issue step stay those of
# this checkout (the deployed stand may be older than this logic). The checked version (dev release tag, else short SHA)
# is in the log, in summary.md, in report.redacted.json and in every issue.
#
# Usage: scripts/qa/e2e-regression-run.sh [--from-report <playwright-report.json>]
#   --from-report  skip the reachability check, the version check and the suite and process an existing Playwright JSON
#                  report (issue step again after a run, self-test with the fixtures in scripts/qa/fixtures). The
#                  version then comes from E2E_REGRESSION_VERSION (no value: "unbekannt").
#
# Env (names only; values come from the CronJob, never from the repository):
#   PLAYWRIGHT_BASE_URL     required: URL of the test system (test mode, see README)
#   PLAYWRIGHT_EMBEDDING_URL  required for @t692: URL of the embedding service (without it that case is red)
#   E2E_REGRESSION_REPO     owner/name of the repository the issues go to (required unless dry run)
#   GH_TOKEN                token with `issues: write` (required unless dry run)
#   E2E_REGRESSION_OUT_DIR  output directory, default ./e2e-regression (report.json, results/, report/, public/)
#   E2E_REGRESSION_RUN_URL  optional link or label of the run in the issues (default: "Cluster-Lauf <UTC time>")
#   E2E_REGRESSION_VERSION  only with --from-report: label of the stand the report belongs to (dev release tag or short SHA)
#   E2E_REGRESSION_DRY_RUN  1 = print what would be filed, file nothing (gh optional: without it no open issues are read)
#   E2E_REGRESSION_GLOBAL_TIMEOUT_MIN
#                           time limit of the Playwright suite in whole minutes, default 135 (`--global-timeout`)
#   PLAYWRIGHT_MARKETING_URL, PLAYWRIGHT_RESEND_API_KEY, PLAYWRIGHT_T274_DATABASE_URL,
#   PLAYWRIGHT_T274_RESEND_FROM_EMAIL, PLAYWRIGHT_T274_MAIL_BASE, PLAYWRIGHT_MAIL_OUTBOX
#                           optional, for single cases; empty ones are unset so those cases skip themselves
#   PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY
#                           reason why the CSP is rewritten in front of the app (@t894 skips only the check for
#                           upgrade-insecure-requests). Unset or blank: the script passes a default reason (the test
#                           system's nginx sidecar csp-proxy removes the directive on purpose); a value from outside stays
#
# Exit codes:
#   0  suite green (flaky cases count as green), no issues
#   1  red cases; their issues are filed (or printed in a dry run)
#   2  usage or configuration error (also a missing or empty PLAYWRIGHT_BASE_URL, with --from-report too); nothing ran
#   3  redaction or leak guard stopped: a secret, host or IP address remained; nothing published
#   4  infrastructure error (test system unreachable, version of the test system not readable, its SHA not found or its
#      worktree/install failed, no report, errors outside of tests only); no issues
#   5  issue step failed (gh error, open issues not readable)
#
# Time limit: the suite gets `--global-timeout` (E2E_REGRESSION_GLOBAL_TIMEOUT_MIN, default 135 min; ignored with
# --from-report). Playwright then stops by itself and still writes its JSON report. The case running at that moment
# and the cases that did not start count as skipped, not red: they get no issue. The time limit shows up under
# "Fehler außerhalb der Tests" in the summary. A run that only hit the time limit (no red case) ends with exit 4; red
# cases from before the limit still give exit 1 and their issues; this includes a case whose first attempt went red
# and whose retry the limit cancelled. The script itself has no other limit (reachability
# check, redaction and issue step take minutes at most). The CronJob must set its own hard limit above it
# (`activeDeadlineSeconds`, e.g. 9000 s = 150 min): when that one stops the pod, there is no report and no issue.
set -uo pipefail

# Physical path (symlinks resolved): Node prints that one in stack traces. The logical one is kept for the redaction.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
ROOT_LOGICAL="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ISSUES=(bun "$ROOT/scripts/qa/e2e-regression-issues.ts")

say() { echo "e2e-regression: $*"; }
fail() {
  echo "e2e-regression: $2" >&2
  exit "$1"
}

# Temporary worktree of the deployed stand (#1245): removed on every way out, also on a failed or interrupted run.
stand_tmp=""
cleanup() {
  if [[ -n "$stand_tmp" ]]; then
    git -C "$ROOT" worktree remove --force "$stand_tmp/stand" >/dev/null 2>&1
    rm -rf "$stand_tmp"
    git -C "$ROOT" worktree prune >/dev/null 2>&1
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Same rule as VERSION_LABEL in e2e-regression-issues.ts: a plain token, so the redaction leaves it alone.
VERSION_PATTERN='^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$'

from_report=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --from-report)
      [[ $# -ge 2 && -n "$2" ]] || fail 2 "--from-report braucht eine Datei."
      from_report="$2"
      shift 2
      ;;
    *) fail 2 "unbekanntes Argument: $1 (siehe Kopf von scripts/qa/e2e-regression-run.sh)" ;;
  esac
done

# Only a run of the suite uses the time limit; --from-report ignores it.
timeout_min="${E2E_REGRESSION_GLOBAL_TIMEOUT_MIN:-135}"
if [[ -z "$from_report" && ! "$timeout_min" =~ ^[1-9][0-9]{0,3}$ ]]; then
  fail 2 "E2E_REGRESSION_GLOBAL_TIMEOUT_MIN muss eine ganze Zahl von 1 bis 9999 sein (Minuten)."
fi

dry_run=false
if [[ "${E2E_REGRESSION_DRY_RUN:-}" == "1" ]]; then dry_run=true; fi
command -v bun >/dev/null 2>&1 || fail 2 "bun fehlt."
if [[ "$dry_run" == "false" ]]; then
  [[ -n "${E2E_REGRESSION_REPO:-}" ]] || fail 2 "E2E_REGRESSION_REPO fehlt (owner/name); für einen Lauf ohne Issues E2E_REGRESSION_DRY_RUN=1 setzen."
  [[ -n "${GH_TOKEN:-}" ]] || fail 2 "GH_TOKEN fehlt (Token mit issues: write); für einen Lauf ohne Issues E2E_REGRESSION_DRY_RUN=1 setzen."
  command -v gh >/dev/null 2>&1 || fail 2 "gh (GitHub CLI) fehlt."
fi

# Required in both modes: without it the redaction would not know the host of the test system.
# Never print the URL: the container log is internal, but it is no place for it either.
base_url="${PLAYWRIGHT_BASE_URL:-}"
[[ -n "${base_url//[[:space:]]/}" ]] || fail 2 "PLAYWRIGHT_BASE_URL fehlt oder ist leer."

# Optional values for single cases: an empty variable would count as set, so unset it.
for name in PLAYWRIGHT_MARKETING_URL PLAYWRIGHT_RESEND_API_KEY PLAYWRIGHT_T274_DATABASE_URL \
  PLAYWRIGHT_T274_RESEND_FROM_EMAIL PLAYWRIGHT_T274_MAIL_BASE PLAYWRIGHT_MAIL_OUTBOX; do
  if [[ -n "${!name:-}" ]]; then say "$name: gesetzt"; else unset "$name"; say "$name: nicht gesetzt"; fi
done

# The nginx sidecar csp-proxy of the test system removes upgrade-insecure-requests on purpose (#921), so @t894 must skip
# only that check there. A value from outside stays; unset or blank (the spec trims it, blank would not skip) gets the default.
csp_reason="${PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY:-}"
if [[ -n "${csp_reason//[[:space:]]/}" ]]; then
  say "PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY: gesetzt"
else
  PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY="Testsystem: nginx-Sidecar csp-proxy entfernt upgrade-insecure-requests"
  say "PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY: Standard"
fi
export PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY

out_dir="${E2E_REGRESSION_OUT_DIR:-./e2e-regression}"
mkdir -p "$out_dir" || fail 2 "Ausgabeordner nicht anlegbar."
out_dir="$(cd "$out_dir" && pwd)" || fail 2 "Ausgabeordner nicht nutzbar."
[[ -n "$out_dir" ]] || fail 2 "Ausgabeordner nicht nutzbar."
public_dir="$out_dir/public"
# A public/ left from an earlier run must go, or its files could be taken for this run's.
rm -rf "$public_dir" || fail 2 "Alter Ordner public/ im Ausgabeordner nicht löschbar."
[[ ! -e "$public_dir" ]] || fail 2 "Alter Ordner public/ im Ausgabeordner nicht löschbar."

# Checkout path, cut from stack traces in everything public (and a finding of the leak guard if left). Physical and
# logical path, one per line, when the checkout sits behind a symlink.
E2E_REGRESSION_ROOT="$ROOT"
if [[ "$ROOT_LOGICAL" != "$ROOT" ]]; then E2E_REGRESSION_ROOT+=$'\n'"$ROOT_LOGICAL"; fi
export E2E_REGRESSION_ROOT

suite_exit=0
version_label=""
stand_root="$ROOT"
if [[ -n "$from_report" ]]; then
  [[ -f "$from_report" ]] || fail 2 "Report $from_report fehlt."
  report="$from_report"
  version_label="${E2E_REGRESSION_VERSION:-unbekannt}"
  [[ "$version_label" =~ $VERSION_PATTERN ]] || fail 2 "E2E_REGRESSION_VERSION muss ein Dev-Release-Tag oder Kurz-SHA sein (Buchstaben, Ziffern, . _ + -; höchstens 64 Zeichen)."
  say "Report aus Datei, ohne Suite."
  say "Geprüfte Version: $version_label (aus E2E_REGRESSION_VERSION, nicht vom Testsystem gelesen)."
else
  command -v curl >/dev/null 2>&1 || fail 2 "curl fehlt."
  code="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 20 --retry 2 --retry-delay 10 \
    --retry-all-errors "${base_url%/}/api/config" 2>/dev/null)"
  status=$?
  if [[ $status -ne 0 ]]; then
    fail 4 "Infrastrukturfehler: Testsystem nicht erreichbar (curl-Exit $status, z. B. 6 = Name nicht auflösbar, 7 = keine Verbindung, 28 = Zeitüberschreitung). Keine Tests, keine Issues."
  fi
  if [[ "$code" != "200" ]]; then
    fail 4 "Infrastrukturfehler: /api/config antwortet mit HTTP $code statt 200. Keine Tests, keine Issues."
  fi
  say "Testsystem erreichbar (/api/config: HTTP 200)."

  # Version of the test system (#1245): /api/version answers getBuildInfo. Without a readable version there is no stand to
  # check the specs of, so nothing runs. The URL is never printed.
  version_file="$(mktemp "${TMPDIR:-/tmp}/e2e-regression-version.XXXXXX")" || fail 4 "Infrastrukturfehler: temporäre Datei für die Version nicht anlegbar. Keine Tests, keine Issues."
  code="$(curl --silent --output "$version_file" --write-out '%{http_code}' --max-time 20 --retry 2 --retry-delay 10 \
    --retry-all-errors "${base_url%/}/api/version" 2>/dev/null)"
  status=$?
  if [[ $status -ne 0 ]]; then
    rm -f "$version_file"
    fail 4 "Infrastrukturfehler: Version des Testsystems nicht lesbar (/api/version, curl-Exit $status). Keine Tests, keine Issues."
  fi
  if [[ "$code" != "200" ]]; then
    rm -f "$version_file"
    fail 4 "Infrastrukturfehler: Version des Testsystems nicht lesbar (/api/version antwortet mit HTTP $code statt 200). Keine Tests, keine Issues."
  fi
  # `<gitSha>|<gitTag>`; an empty or malformed field stays empty. Anything that is not JSON gives an empty line.
  stand="$(E2E_VERSION_FILE="$version_file" bun -e '
    let info = {};
    try { info = JSON.parse(await Bun.file(process.env.E2E_VERSION_FILE).text()) ?? {}; } catch {}
    const sha = typeof info.gitSha === "string" && /^[0-9a-f]{7,40}$/i.test(info.gitSha.trim()) ? info.gitSha.trim() : "";
    const tag = typeof info.gitTag === "string" && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(info.gitTag.trim()) ? info.gitTag.trim() : "";
    console.log(`${sha}|${tag}`);
  ' 2>/dev/null)"
  rm -f "$version_file"
  stand_sha="${stand%%|*}"
  stand_tag="${stand#*|}"
  if [[ -z "$stand_sha" && -z "$stand_tag" ]]; then
    fail 4 "Infrastrukturfehler: Version des Testsystems nicht lesbar (/api/version nennt weder gitSha noch gitTag). Keine Tests, keine Issues."
  fi
  if [[ -n "$stand_tag" ]]; then version_label="$stand_tag"; else version_label="${stand_sha:0:7}"; fi
  say "Geprüfte Version: $version_label."

  # The SHA of that stand in this checkout (tag: the commit it points to). Not there: fetch once; still not: exit 4.
  command -v git >/dev/null 2>&1 || fail 4 "Infrastrukturfehler: git fehlt, der Stand $version_label des Testsystems lässt sich nicht auschecken. Keine Tests, keine Issues."
  git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1 || fail 4 "Infrastrukturfehler: Der Checkout ist kein Git-Repository, der Stand $version_label des Testsystems lässt sich nicht auschecken. Keine Tests, keine Issues."
  stand_commit=""
  find_stand() {
    if [[ -n "$stand_sha" ]]; then
      stand_commit="$(git -C "$ROOT" rev-parse --verify --quiet "${stand_sha}^{commit}" 2>/dev/null)" && return 0
    else
      stand_commit="$(git -C "$ROOT" rev-parse --verify --quiet "refs/tags/${stand_tag}^{commit}" 2>/dev/null)" && return 0
    fi
    stand_commit=""
    return 1
  }
  if ! find_stand; then
    say "Stand $version_label nicht im Checkout; hole Branches und Tags von origin."
    fetch=(git -C "$ROOT" fetch --quiet --tags origin)
    if command -v timeout >/dev/null 2>&1; then fetch=(timeout 300 "${fetch[@]}"); fi
    GIT_TERMINAL_PROMPT=0 "${fetch[@]}" >/dev/null 2>&1
    find_stand || true
    if [[ -z "$stand_commit" && ${#stand_sha} -eq 40 ]]; then
      fetch=(git -C "$ROOT" fetch --quiet origin "$stand_sha")
      if command -v timeout >/dev/null 2>&1; then fetch=(timeout 300 "${fetch[@]}"); fi
      GIT_TERMINAL_PROMPT=0 "${fetch[@]}" >/dev/null 2>&1
      find_stand || true
    fi
  fi
  [[ -n "$stand_commit" ]] || fail 4 "Infrastrukturfehler: Der Stand $version_label des Testsystems ist im Checkout nicht zu finden, auch nicht nach git fetch. Keine Tests, keine Issues."

  head_commit="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null)"
  if [[ "$head_commit" == "$stand_commit" ]]; then
    say "Checkout steht auf dem Stand des Testsystems (${stand_commit:0:7})."
  else
    say "Checkout steht auf ${head_commit:0:7}, das Testsystem auf ${stand_commit:0:7}: Specs aus einem Worktree des ausgerollten Stands."
    stand_tmp="$(mktemp -d "${TMPDIR:-/tmp}/e2e-regression-stand.XXXXXX")" || fail 4 "Infrastrukturfehler: Ordner für den Worktree des Stands nicht anlegbar. Keine Tests, keine Issues."
    git -C "$ROOT" worktree add --detach --quiet "$stand_tmp/stand" "$stand_commit" >/dev/null 2>&1 ||
      fail 4 "Infrastrukturfehler: Worktree des Stands ${stand_commit:0:7} nicht anlegbar. Keine Tests, keine Issues."
    stand_root="$(cd "$stand_tmp/stand" && pwd -P)"
    # The worktree path is cut from public texts like the checkout path (see E2E_REGRESSION_ROOT above).
    E2E_REGRESSION_ROOT+=$'\n'"$stand_root"
    stand_logical="$(cd "$stand_tmp/stand" && pwd)"
    if [[ "$stand_logical" != "$stand_root" ]]; then E2E_REGRESSION_ROOT+=$'\n'"$stand_logical"; fi
    export E2E_REGRESSION_ROOT
    (cd "$stand_root" && bun install --frozen-lockfile) ||
      fail 4 "Infrastrukturfehler: bun install --frozen-lockfile im Worktree des Stands ${stand_commit:0:7} fehlgeschlagen. Keine Tests, keine Issues."
  fi

  report="$out_dir/report.json"
  rm -f "$report"
  # --retries=1 (the config has 0): a case that passes on its retry is flaky and files no issue.
  # --reporter replaces the reporters of the config (no HTML report). --grep "@t[0-9]": titles with a ticket mark.
  # --global-timeout: Playwright stops in time and still writes the report (see "Time limit" above).
  (
    cd "$stand_root/apps/app" &&
      PLAYWRIGHT_ARTIFACTS_DIR="$out_dir" PLAYWRIGHT_JSON_OUTPUT_NAME="$report" \
        bun run test:e2e:testsystem --grep "@t[0-9]" --retries=1 --reporter=list,json \
          --global-timeout="$((timeout_min * 60000))"
  )
  suite_exit=$?
  say "Playwright beendet mit Exit $suite_exit."
  [[ -f "$report" ]] || fail 4 "Infrastrukturfehler: kein Playwright-Report ($report). Keine Issues."
fi

# IP addresses of the test system, so the redaction names them <E2E_TEST_SYSTEM_IPS> (any other IP becomes <ip>).
E2E_TEST_SYSTEM_IPS="$(bash "$ROOT/scripts/qa/e2e-regression-ips.sh" "$base_url" "${PLAYWRIGHT_EMBEDDING_URL:-}" "${PLAYWRIGHT_MARKETING_URL:-}" \
  "${PLAYWRIGHT_T274_DATABASE_URL:-}" "${PLAYWRIGHT_T274_MAIL_BASE:-}" | tr '\n' ' ')"
export E2E_TEST_SYSTEM_IPS

# Redacted copy (report.redacted.json, summary.md): refuses to write when a secret, host or IP address remains.
if ! "${ISSUES[@]}" redact --report "$report" --out-dir "$public_dir" --version "$version_label"; then
  fail 3 "Schwärzung angehalten: Im öffentlichen Report stünde noch ein Secret, Host oder eine IP-Adresse. Nichts veröffentlicht."
fi

red="$(E2E_REDACTED="$public_dir/report.redacted.json" bun -e '
  const c = (await Bun.file(process.env.E2E_REDACTED).json()).counts ?? {};
  console.log((c.failed ?? 0) + (c.timedOut ?? 0) + (c.interrupted ?? 0));
')" || fail 4 "Report nicht auswertbar."
say "Rote Fälle: $red."

if [[ "$red" -eq 0 ]]; then
  if [[ $suite_exit -ne 0 ]]; then
    fail 4 "Infrastrukturfehler: Playwright-Exit $suite_exit ohne roten Fall (Fehler außerhalb der Tests, siehe Zusammenfassung). Keine Issues."
  fi
  say "Grün: keine Issues."
  exit 0
fi

mode=()
if [[ "$dry_run" == "true" ]]; then mode=(--dry-run); fi
repo=()
if [[ -n "${E2E_REGRESSION_REPO:-}" ]]; then repo=(--repo "$E2E_REGRESSION_REPO"); fi
run_url="${E2E_REGRESSION_RUN_URL:-Cluster-Lauf $(date -u +%Y-%m-%dT%H:%MZ)}"
"${ISSUES[@]}" issues --report "$report" --run-url "$run_url" --version "$version_label" --max-issues 20 ${repo[@]+"${repo[@]}"} ${mode[@]+"${mode[@]}"}
issues_exit=$?
case $issues_exit in
  0) exit 1 ;;
  3) fail 3 "Leck-Sperre: nichts angelegt." ;;
  *) fail 5 "Issue-Schritt fehlgeschlagen (Exit $issues_exit)." ;;
esac
