#!/usr/bin/env bash
# Throwaway BloomMD test environment. See deploy/local/TESTUMGEBUNG.md.
#   testenv.sh up | down | status | test
set -euo pipefail

repo="$(cd "$(dirname "$0")/../.." && pwd)"
state="${BLOOMMD_TESTENV_DIR:-$HOME/.cache/bloommd-testenv}"
project="${BLOOMMD_TESTENV_PROJECT:-bloommd-testenv}"
need_mib="${TESTENV_MIN_FREE_MIB:-4000}"

compose() {
  docker compose -p "$project" --env-file "$state/env" \
    -f "$repo/deploy/local/docker-compose.yml" -f "$repo/deploy/local/docker-compose.testenv.yml" --profile full "$@"
}

# Only public images are pulled. An anonymous config for this script keeps Docker from asking the system
# keychain, which blocks runs without a person at the screen. The user's own Docker config is not touched.
anonymous_docker() {
  local host
  host=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
  mkdir -p "$state/docker"
  # The empty `auths` entry stops the CLI from falling back to the keychain helper on its own.
  printf '{"auths":{"example.invalid":{}},"cliPluginsExtraDirs":["%s"]}\n' "${DOCKER_CONFIG:-$HOME/.docker}/cli-plugins" >"$state/docker/config.json"
  export DOCKER_HOST="${DOCKER_HOST:-$host}" DOCKER_CONFIG="$state/docker"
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
  if [ -f "$state/env" ]; then
    # Only this project: its containers, networks, volumes and images. No prune.
    compose down --volumes --remove-orphans --rmi local
    rm -rf "$state"
    echo "Testumgebung gestoppt und entfernt."
  else
    echo "Keine Testumgebung angelegt."
  fi
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  status) [ -f "$state/env" ] && compose ps && info || echo "Keine Testumgebung angelegt." ;;
  test) cd "$repo" && exec bun run deploy/local/testenv/scribe-e2e.ts ;;
  *) echo "Aufruf: $0 up | down | status | test" >&2; exit 2 ;;
esac
