#!/usr/bin/env bash
# Auto-update pixro-gateway from GHCR with health-check rollback.
# Designed for a nearly-full Pi disk: keeps only current + previous image digests.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

IMAGE_REF="${PIXRO_IMAGE:-ghcr.io/alyssonm/pixro-gateway:main}"
COMPOSE="${COMPOSE:-docker compose}"
STATE_DIR="${STATE_DIR:-$DIR/.update-state}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8788/health}"
HEALTH_TRIES="${HEALTH_TRIES:-12}"
HEALTH_SLEEP="${HEALTH_SLEEP:-5}"
LOCK_FILE="${LOCK_FILE:-/tmp/pixro-gateway-update.lock}"

mkdir -p "$STATE_DIR"
CURRENT_FILE="$STATE_DIR/current.digest"
PREVIOUS_FILE="$STATE_DIR/previous.digest"
LOG_TAG="pixro-update"

log() { echo "[$LOG_TAG] $*"; }

acquire_lock() {
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$LOCK_FILE"
    flock -n 9 || { log "another updater is running; exiting"; exit 0; }
  fi
}

digest_of() {
  # Resolve a local image name/tag to its repo digest if present, else Id.
  local ref="$1"
  docker image inspect --format '{{if .RepoDigests}}{{index .RepoDigests 0}}{{else}}{{.Id}}{{end}}' "$ref" 2>/dev/null || true
}

remote_digest() {
  # Ask the registry for the manifest digest of IMAGE_REF without leaving extras behind.
  local out
  if out="$(docker buildx imagetools inspect "$IMAGE_REF" --format '{{println .Manifest.Digest}}' 2>/dev/null)"; then
    echo "$out" | head -n1 | tr -d '\r'
    return 0
  fi
  # Fallback: docker manifest inspect
  if out="$(docker manifest inspect "$IMAGE_REF" 2>/dev/null)"; then
    echo "$out" | sed -n 's/.*"digest"[[:space:]]*:[[:space:]]*"\(sha256:[^"]*\)".*/\1/p' | head -n1
    return 0
  fi
  return 1
}

wait_healthy() {
  local i
  for i in $(seq 1 "$HEALTH_TRIES"); do
    if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
      # Prefer container health when available; HTTP ok is enough for liveness.
      if docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}healthy{{end}}' pixro-gateway 2>/dev/null | grep -Eq 'healthy|starting'; then
        if docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}healthy{{end}}' pixro-gateway 2>/dev/null | grep -q healthy; then
          return 0
        fi
      else
        return 0
      fi
    fi
    sleep "$HEALTH_SLEEP"
  done
  return 1
}

prune_old_images() {
  local keep_current="${1:-}"
  local keep_previous="${2:-}"
  local id
  # Remove dangling / untagged pixro-gateway images except the two keep digests.
  while read -r id; do
    [ -z "$id" ] && continue
    local digests
    digests="$(docker image inspect --format '{{range .RepoDigests}}{{.}} {{end}}{{.Id}}' "$id" 2>/dev/null || true)"
    if [ -n "$keep_current" ] && echo "$digests" | grep -Fq "$keep_current"; then
      continue
    fi
    if [ -n "$keep_previous" ] && echo "$digests" | grep -Fq "$keep_previous"; then
      continue
    fi
    log "pruning old image $id"
    docker image rm -f "$id" >/dev/null 2>&1 || true
  done < <(docker images "ghcr.io/alyssonm/pixro-gateway" -q | sort -u)
  docker image prune -f >/dev/null 2>&1 || true
}

rollback() {
  local prev="$1"
  log "health check failed; rolling back to $prev"
  if [ -z "$prev" ]; then
    log "no previous digest recorded; leaving failed container for inspection"
    return 1
  fi
  PIXRO_IMAGE="$prev" $COMPOSE up -d --force-recreate pixro-gateway
  if wait_healthy; then
    log "rollback succeeded"
    echo "$prev" >"$CURRENT_FILE"
    return 0
  fi
  log "rollback health check also failed"
  return 1
}

acquire_lock

# Load .env for compose variable substitution when run from systemd.
if [ -f "$DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$DIR/.env"
  set +a
  IMAGE_REF="${PIXRO_IMAGE:-$IMAGE_REF}"
fi

log "checking $IMAGE_REF"

REMOTE="$(remote_digest || true)"
if [ -z "$REMOTE" ]; then
  log "could not resolve remote digest; skipping"
  exit 0
fi

# Canonical form: repo@sha256:...
REPO="${IMAGE_REF%%:*}"
REPO="${REPO%%@*}"
REMOTE_REF="${REPO}@${REMOTE}"

LOCAL_CURRENT="$(cat "$CURRENT_FILE" 2>/dev/null || true)"
if [ -z "$LOCAL_CURRENT" ]; then
  LOCAL_CURRENT="$(digest_of pixro-gateway 2>/dev/null || digest_of "$IMAGE_REF" || true)"
fi

if [ -n "$LOCAL_CURRENT" ] && echo "$LOCAL_CURRENT" | grep -Fq "$REMOTE"; then
  log "already on $REMOTE"
  exit 0
fi

PREVIOUS="$LOCAL_CURRENT"
log "updating to $REMOTE_REF (previous=${PREVIOUS:-none})"

# Pull the new digest explicitly (one platform layer set).
docker pull "$REMOTE_REF"

# Point compose at the digest and recreate.
PIXRO_IMAGE="$REMOTE_REF" $COMPOSE up -d --force-recreate pixro-gateway

if wait_healthy; then
  log "update healthy"
  if [ -n "$PREVIOUS" ]; then
    echo "$PREVIOUS" >"$PREVIOUS_FILE"
  fi
  echo "$REMOTE_REF" >"$CURRENT_FILE"
  # Keep compose .env image on the floating tag; runtime is pinned via state files.
  prune_old_images "$REMOTE_REF" "$(cat "$PREVIOUS_FILE" 2>/dev/null || true)"
  exit 0
fi

rollback "${PREVIOUS:-}"
exit 1
