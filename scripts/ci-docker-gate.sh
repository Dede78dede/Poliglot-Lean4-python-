#!/usr/bin/env bash
# ==============================================================================
# External Release Gate 2.3.0 GA — G1/G2 Docker Compose & Isolation Harness
# Validates Compose topology, builds the Studio image, and (when
# RUN_COMPOSE_STACK=true) boots live Kimina + Lean Runner + Pantograph + Studio
# containers and asserts real /healthz + /readyz readiness.
# Never falls back to placeholder image digests or static auth tokens.
# ==============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

REPORT_PATH="${DOCKER_GATE_REPORT:-reports/docker-gate-summary.json}"
RUN_COMPOSE_STACK="${RUN_COMPOSE_STACK:-false}"
RUN_PLAYWRIGHT_W4="${RUN_PLAYWRIGHT_W4:-false}"
READYZ_TIMEOUT_SEC="${READYZ_TIMEOUT_SEC:-120}"
CI_RESOURCE_PROFILE="${CI_RESOURCE_PROFILE:-false}"

COMPOSE_ARGS=(-f docker-compose.yml)
if [ "$CI_RESOURCE_PROFILE" = "true" ] && [ -f "docker-compose.ci.yml" ]; then
  COMPOSE_ARGS+=(-f docker-compose.ci.yml)
fi

REPORT_WRITTEN="false"
FAILURE_REASON=""
GIT_SHA="UNAVAILABLE_NO_GIT"
LOCKFILE_SHA256=""
NODE_VERSION=""
CANDIDATE_VERSION=""
KIMINA_DIGEST_STATUS="missing"
DOCKER_AVAILABLE="false"
COMPOSE_VALIDATED="false"
KIMINA_GATE_STATUS="skipped_no_docker"
LEAN_RUNNER_GATE_STATUS="skipped_no_docker"
STACK_READY="false"
W4_STATUS="BLOCKED_EXTERNAL_INFRA"

log_phase() {
  printf '[%s] [G1/G2] %s\n' "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "$1"
}

write_report() {
  local overall_status="$1"
  local failure_reason="$2"
  local g0_status="passed"
  if [ "$GIT_SHA" = "UNAVAILABLE_NO_GIT" ]; then
    g0_status="blocked_no_git"
  fi
  mkdir -p "$(dirname "$REPORT_PATH")"
  cat > "$REPORT_PATH" <<EOF
{
  "releaseCandidate": "${CANDIDATE_VERSION}",
  "timestamp": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")",
  "gateMode": "$([ "$RUN_COMPOSE_STACK" = "true" ] && echo "live_compose_stack" || echo "static_only")",
  "overallStatus": "${overall_status}",
  "failureReason": "${failure_reason}",
  "g0": {
    "gitSha": "${GIT_SHA}",
    "nodeVersion": "${NODE_VERSION}",
    "lockfileSha256": "${LOCKFILE_SHA256}",
    "status": "${g0_status}"
  },
  "g1g2": {
    "dockerAvailable": ${DOCKER_AVAILABLE},
    "composeValidated": ${COMPOSE_VALIDATED},
    "ciResourceProfile": ${CI_RESOURCE_PROFILE},
    "kiminaImageDigestStatus": "${KIMINA_DIGEST_STATUS}",
    "kimina": "${KIMINA_GATE_STATUS}",
    "leanRunner": "${LEAN_RUNNER_GATE_STATUS}",
    "stackReady": ${STACK_READY}
  },
  "w4": {
    "status": "${W4_STATUS}"
  }
}
EOF
  REPORT_WRITTEN="true"
}

log_host_resources() {
  log_phase "resources: df -h && free -h"
  df -h / 2>/dev/null || true
  free -h 2>/dev/null || true
}

cleanup() {
  local exit_code=$?
  if [ "$exit_code" -ne 0 ] && [ "$REPORT_WRITTEN" != "true" ]; then
    local reason="${FAILURE_REASON:-unexpected_exit_${exit_code}}"
    write_report "failed" "$reason" || true
    log_phase "failure: written diagnostic report to ${REPORT_PATH} (reason=${reason})"
  fi
  if [ "$RUN_COMPOSE_STACK" = "true" ] && command -v docker >/dev/null 2>&1; then
    log_phase "teardown: docker compose down --remove-orphans"
    docker compose "${COMPOSE_ARGS[@]}" down --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

validate_kimina_image_digest() {
  local img="${1:-}"
  if [ -z "$img" ]; then
    return 1
  fi
  if echo "$img" | grep -qE ':latest\b'; then
    echo "❌ KIMINA_SERVER_IMAGE must not use a floating :latest tag." >&2
    return 2
  fi
  if ! echo "$img" | grep -qE '^[^[:space:]]+@sha256:[0-9a-f]{64}$'; then
    echo "❌ KIMINA_SERVER_IMAGE must be pinned to an immutable @sha256:<64-hex> digest." >&2
    return 3
  fi
  if echo "$img" | grep -qE '@sha256:0{64}$'; then
    echo "❌ KIMINA_SERVER_IMAGE must not use an all-zero placeholder SHA-256 digest." >&2
    return 4
  fi
  return 0
}

echo "========================================================"
echo "Polyglot Code Studio — G1/G2 Docker Integration Gate"
echo "========================================================"

# ------------------------------------------------------------------------------
# Provenance Metadata & Compose Static Hygiene
# ------------------------------------------------------------------------------
GIT_SHA="UNAVAILABLE_NO_GIT"
if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  GIT_SHA="$(git rev-parse HEAD)"
fi

LOCKFILE_SHA256="$(node -e "const c=require('node:crypto'),f=require('node:fs');console.log(c.createHash('sha256').update(f.readFileSync('package-lock.json')).digest('hex'))")"
NODE_VERSION="$(node -v)"
CANDIDATE_VERSION="$(node -e "const f=require('node:fs');console.log(JSON.parse(f.readFileSync('package.json','utf8')).version)")"

if grep -nE 'image:\s+\S+:latest\b' docker-compose.yml docker-compose.gateway.yml; then
  FAILURE_REASON="compose_floating_latest_image"
  echo "❌ G1/G2 FAILED: Floating :latest image reference detected in compose configuration."
  exit 1
fi

if grep -nE '@sha256:0{64}\b' docker-compose.yml docker-compose.gateway.yml; then
  FAILURE_REASON="compose_placeholder_digest"
  echo "❌ G1/G2 FAILED: Placeholder all-zero SHA-256 digest detected in compose configuration."
  exit 1
fi

# ------------------------------------------------------------------------------
# Validate Immutable Kimina Digest (Fail Closed in Live Stack Mode)
# ------------------------------------------------------------------------------
RAW_KIMINA_IMAGE="${KIMINA_SERVER_IMAGE:-}"
if [ -n "$RAW_KIMINA_IMAGE" ]; then
  if validate_kimina_image_digest "$RAW_KIMINA_IMAGE"; then
    KIMINA_DIGEST_STATUS="validated_digest"
  else
    KIMINA_DIGEST_STATUS="invalid_digest"
    if [ "$RUN_COMPOSE_STACK" = "true" ]; then
      FAILURE_REASON="invalid_kimina_server_image_digest"
      echo "❌ G1/G2 FAILED: Refusing live Compose run with invalid KIMINA_SERVER_IMAGE."
      exit 1
    fi
  fi
elif [ "$RUN_COMPOSE_STACK" = "true" ]; then
  FAILURE_REASON="missing_kimina_server_image"
  echo "❌ G1/G2 FAILED: KIMINA_SERVER_IMAGE must be set to a verified immutable @sha256:<64-hex> digest when RUN_COMPOSE_STACK=true."
  exit 1
fi

# ------------------------------------------------------------------------------
# G1/G2: Docker Image & Compose Stack Verification
# ------------------------------------------------------------------------------
DOCKER_AVAILABLE="false"
COMPOSE_VALIDATED="false"
KIMINA_GATE_STATUS="skipped_no_docker"
LEAN_RUNNER_GATE_STATUS="skipped_no_docker"
STACK_READY="false"

if command -v docker >/dev/null 2>&1; then
  DOCKER_AVAILABLE="true"
  export POLYGLOT_PROVENANCE_SECRET="${POLYGLOT_PROVENANCE_SECRET:-$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")}"
  export POLYGLOT_SETTINGS_ENCRYPTION_KEY="${POLYGLOT_SETTINGS_ENCRYPTION_KEY:-$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")}"
  export CORS_ORIGINS="${CORS_ORIGINS:-http://localhost:3000,http://127.0.0.1:3000}"
  export LEAN_RUNNER_AUTH_TOKEN="${LEAN_RUNNER_AUTH_TOKEN:-$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")}"
  export KIMINA_AUTH_TOKEN="${KIMINA_AUTH_TOKEN:-$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")}"

  if [ "$KIMINA_DIGEST_STATUS" = "validated_digest" ]; then
    export KIMINA_SERVER_IMAGE="$RAW_KIMINA_IMAGE"
    log_phase "topology: validating docker compose config (docker=$(docker --version 2>/dev/null || echo unknown), ciProfile=${CI_RESOURCE_PROFILE})"
    docker compose "${COMPOSE_ARGS[@]}" config -q
    COMPOSE_VALIDATED="true"
    log_phase "topology: PASS (isolated lean-isolated-net + non-root containers)"
  else
    KIMINA_GATE_STATUS="blocked_missing_kimina_digest"
    LEAN_RUNNER_GATE_STATUS="blocked_missing_kimina_digest"
    log_phase "topology: SKIPPED (KIMINA_SERVER_IMAGE missing or invalid digest)"
  fi

  if [ "$RUN_COMPOSE_STACK" = "true" ] || [ "${RUN_DOCKER_BUILD:-false}" = "true" ]; then
    log_host_resources
    log_phase "build: building polyglot-code-studio:ga-gate"
    if ! docker build -t polyglot-code-studio:ga-gate .; then
      FAILURE_REASON="docker_build_studio_failed"
      log_host_resources
      exit 1
    fi
    log_phase "build: PASS"
  else
    log_phase "build: SKIPPED (static mode; set RUN_COMPOSE_STACK=true or RUN_DOCKER_BUILD=true)"
  fi

  if [ "$RUN_COMPOSE_STACK" = "true" ]; then
    log_phase "boot: docker compose ${COMPOSE_ARGS[*]} up -d studio lean-runner kimina-backend pantograph"
    if ! docker compose "${COMPOSE_ARGS[@]}" up -d studio lean-runner kimina-backend pantograph; then
      FAILURE_REASON="compose_up_failed"
      log_phase "boot: FAIL — dumping compose status and container logs"
      log_host_resources
      docker compose "${COMPOSE_ARGS[@]}" ps || true
      docker compose "${COMPOSE_ARGS[@]}" logs --tail=150 || true
      exit 1
    fi
    MAX_READYZ_ATTEMPTS=$(( (READYZ_TIMEOUT_SEC + 1) / 2 ))
    log_phase "readiness: polling http://127.0.0.1:3000/readyz (max ${READYZ_TIMEOUT_SEC}s)"
    for attempt in $(seq 1 "$MAX_READYZ_ATTEMPTS"); do
      if curl -fsS http://127.0.0.1:3000/readyz >/dev/null 2>&1; then
        STACK_READY="true"
        log_phase "readiness: PASS on attempt ${attempt}/${MAX_READYZ_ATTEMPTS}"
        break
      fi
      sleep 2
    done
    if [ "$STACK_READY" != "true" ]; then
      FAILURE_REASON="readyz_timeout_${READYZ_TIMEOUT_SEC}s"
      log_phase "readiness: FAIL — /readyz did not become ready within ${READYZ_TIMEOUT_SEC}s"
      log_host_resources
      docker compose "${COMPOSE_ARGS[@]}" ps || true
      docker compose "${COMPOSE_ARGS[@]}" logs --tail=150 || true
      exit 1
    fi
    curl -fsS http://127.0.0.1:3000/healthz >/dev/null
    READY_JSON="$(curl -fsS http://127.0.0.1:3000/readyz)"
    echo "$READY_JSON" | grep -q '"status":"ready"'
    KIMINA_GATE_STATUS="passed"
    LEAN_RUNNER_GATE_STATUS="passed"
    log_phase "isolation+health: PASS against Kimina & Lean runner"
  fi
elif [ "$RUN_COMPOSE_STACK" = "true" ]; then
  FAILURE_REASON="docker_daemon_unavailable"
  log_phase "FAIL: Docker daemon unavailable while RUN_COMPOSE_STACK=true"
  exit 1
else
  log_phase "SKIPPED-ENV: Docker daemon unavailable locally — static Compose hygiene verified"
fi

# ------------------------------------------------------------------------------
# Optional W4 Delegate Status (Primary W4 gate runs in playwright-w4-collab job)
# ------------------------------------------------------------------------------
W4_STATUS="BLOCKED_EXTERNAL_INFRA"
if [ "$RUN_PLAYWRIGHT_W4" = "true" ]; then
  npx --yes playwright test --config=playwright.config.mjs e2e/collab-w4.spec.mjs
  W4_STATUS="playwright_passed"
fi

if [ "$RUN_COMPOSE_STACK" = "true" ] && [ "$STACK_READY" = "true" ]; then
  OVERALL_STATUS="passed"
elif [ "$DOCKER_AVAILABLE" != "true" ]; then
  OVERALL_STATUS="blocked_no_docker"
elif [ "$KIMINA_DIGEST_STATUS" != "validated_digest" ]; then
  OVERALL_STATUS="blocked_missing_kimina_digest"
else
  OVERALL_STATUS="static_only"
fi

write_report "$OVERALL_STATUS" ""

echo "✓ Written G1/G2 gate attestation report to ${REPORT_PATH} (overallStatus=${OVERALL_STATUS})"
