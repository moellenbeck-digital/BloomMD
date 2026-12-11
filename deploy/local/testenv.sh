#!/usr/bin/env bash
# Throwaway BloomMD test environment. See deploy/local/TESTUMGEBUNG.md.
#   testenv.sh up | down | status | test
set -euo pipefail

repo="$(cd "$(dirname "$0")/../.." && pwd)"
state="${BLOOMMD_TESTENV_DIR:-$HOME/.cache/bloommd-testenv}"
project="${BLOOMMD_TESTENV_PROJECT:-bloommd-testenv}"
need_mib="${TESTENV_MIN_FREE_MIB:-4000}"
user_docker_config="${DOCKER_CONFIG:-$HOME/.docker}"

compose() {
  docker compose -p "$project" --env-file "$state/env" \
    -f "$repo/deploy/local/docker-compose.yml" -f "$repo/deploy/local/docker-compose.testenv.yml" --profile full "$@"
}

# Only public images are pulled. An anonymous config for this script keeps Docker from asking the system
# keychain, which blocks runs without a person at the screen. The user's own Docker config is not touched.
anonymous_docker() {
  # DOCKER_CONTEXT wins over DOCKER_HOST, so ask the context unless only DOCKER_HOST is set.
  local host="${DOCKER_HOST:-}"
  if [ -n "${DOCKER_CONTEXT:-}" ] || [ -z "$host" ]; then host=$(docker context inspect --format '{{.Endpoints.docker.Host}}'); fi
  echo "$host" >"$state/host"
  mkdir -p "$state/docker"
  # The empty `auths` entry stops the CLI from falling back to the keychain helper on its own.
  printf '{"auths":{"example.invalid":{}},"cliPluginsExtraDirs":["%s"]}\n' "$user_docker_config/cli-plugins" >"$state/docker/config.json"
  pin_daemon
}

# Every later call goes to the daemon the environment was started on, whatever context is active by then.
pin_daemon() {
  [ -f "$state/host" ] || return 0
  unset DOCKER_CONTEXT
  DOCKER_HOST=$(cat "$state/host")
  export DOCKER_HOST DOCKER_CONFIG="$state/docker"
}

# `down` deletes: only a folder this script created for this project, and only projects of the test environment.
check_state() {
  case "$project" in
    bloommd-testenv | bloommd-testenv-*) ;;
    *) echo "BLOOMMD_TESTENV_PROJECT muss mit bloommd-testenv beginnen. Nichts geändert." >&2; exit 2 ;;
  esac
  [ -e "$state" ] || return 0
  if [ -f "$state/owner" ] && [ "$(cat "$state/owner")" = "$project" ]; then return 0; fi
  if [ -d "$state" ] && [ -z "$(ls -A "$state")" ]; then return 0; fi
  echo "$state gehört nicht zur Testumgebung $project. Nichts geändert." >&2
  exit 1
}

free_port() {
  local port=$1
  while lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; do port=$((port + 1)); done
  echo "$port"
}

# Memory of the Docker VM that no running container uses.
free_mib() {
  local total used
  total=$(docker info --format '{{.MemTotal}}')
  used=$(docker stats --no-stream --format '{{.MemUsage}}' | awk '{ n = $1 + 0; if ($1 ~ /GiB/) n *= 1024; else if ($1 ~ /KiB/) n /= 1024; s += n } END { printf "%d", s }')
  echo $((total / 1048576 - used))
}

info() {
  # shellcheck disable=SC1091
  . "$state/env"
  cat <<TEXT
App:        http://localhost:$WEB_PORT
Anmeldung:  test@bloommd.invalid / Wegwerf-Testzugang-1
Sync:       ws://localhost:$SYNC_PORT
Postgres:   127.0.0.1:$POSTGRES_PORT
Test-Vault: $state/vault
Stoppen:    deploy/local/testenv.sh down
TEXT
}

up() {
  check_state
  pin_daemon
  docker version --format '{{.Server.Version}}' >/dev/null 2>&1 || { echo "Docker läuft nicht." >&2; exit 1; }
  if [ -f "$state/seeded" ]; then
    echo "Die Testumgebung ist schon angelegt."
    compose up -d --wait postgres sync web
    info
    return
  fi
  local free
  free=$(free_mib)
  if [ "$free" -lt "$need_mib" ]; then
    echo "Zu wenig Speicher in der Docker-VM: ${free} MiB frei, ${need_mib} MiB nötig. Nichts gestartet." >&2
    exit 1
  fi
  # Left over from an aborted start: begin again with an empty database.
  if [ -f "$state/env" ]; then compose down --volumes --remove-orphans; fi
  mkdir -p "$state"
  chmod 700 "$state"
  echo "$project" >"$state/owner"
  local web sync db
  web=$(free_port 33100)
  sync=$(free_port 33200)
  db=$(free_port 33300)
  cat >"$state/env" <<TEXT
WEB_PORT=$web
SYNC_PORT=$sync
POSTGRES_PORT=$db
POSTGRES_PASSWORD=bloommd-local-dev
BLOOMMD_SYNC_SECRET=$(openssl rand -hex 32)
BLOOMMD_AUTH_SECRET=$(openssl rand -hex 32)
NEXT_PUBLIC_SITE_URL=http://localhost:$web
NEXT_PUBLIC_APP_URL=http://localhost:$web
SYNC_ALLOWED_ORIGINS=http://localhost:$web,http://127.0.0.1:$web
TEXT
  anonymous_docker
  compose up -d --build --wait postgres sync web
  compose exec -T web bun run deploy/local/testenv/seed-app.ts
  rm -rf "$state/vault"
  (cd "$repo" && bun run deploy/local/testenv/seed-vault.ts "$state/vault")
  touch "$state/seeded"
  info
}

down() {
  check_state
  if [ ! -f "$state/owner" ]; then
    echo "Keine Testumgebung angelegt."
    return
  fi
  pin_daemon
  # Only this project: its containers, networks, volumes and images. No prune.
  if [ -f "$state/env" ]; then compose down --volumes --remove-orphans --rmi local; fi
  # Only what this script created; anything else in the folder stays.
  rm -rf "$state/docker" "$state/vault"
  rm -f "$state/env" "$state/seeded" "$state/host" "$state/owner"
  rmdir "$state" 2>/dev/null || echo "In $state liegen noch fremde Dateien; sie bleiben."
  echo "Testumgebung gestoppt und entfernt."
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  status) check_state; pin_daemon; [ -f "$state/env" ] && compose ps && info || echo "Keine Testumgebung angelegt." ;;
  test) cd "$repo" && exec bun run deploy/local/testenv/scribe-e2e.ts ;;
  *) echo "Aufruf: $0 up | down | status | test" >&2; exit 2 ;;
esac
