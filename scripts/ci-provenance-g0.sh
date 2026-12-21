#!/usr/bin/env bash
# ==============================================================================
# G0 Release Provenance & SBOM Gate (Non-Docker)
# Verifies Git SHA, Node 22 toolchain, package-lock.json integrity, Compose tag
# hygiene (no :latest or placeholder digests), and CycloneDX/SPDX SBOM outputs.
# ==============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

ALLOW_NO_GIT="false"
if [ "${1:-}" = "--allow-no-git" ]; then
  ALLOW_NO_GIT="true"
fi

REPORT_PATH="${G0_REPORT_PATH:-reports/g0-provenance-summary.json}"
CDX_PATH="${SBOM_CDX_PATH:-sbom.cdx.json}"
SPDX_PATH="${SBOM_SPDX_PATH:-sbom.spdx.json}"

echo "========================================================"
echo "Polyglot Code Studio — G0 Provenance & SBOM Gate"
echo "========================================================"

# 1. Commit SHA provenance
GIT_SHA="UNAVAILABLE_NO_GIT"
if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  GIT_SHA="$(git rev-parse HEAD)"
elif [ "$ALLOW_NO_GIT" != "true" ]; then
  echo "❌ G0 FAILED: Git worktree unavailable; cannot attest release commit SHA."
  exit 1
fi

# 2. Node 22+ & package-lock.json integrity
NODE_VERSION="$(node -v)"
NODE_MAJOR="$(echo "$NODE_VERSION" | sed -E 's/^v([0-9]+).*/\1/')"
if [ "${NODE_MAJOR:-0}" -lt 22 ]; then
  echo "❌ G0 FAILED: Node >= 22 required (detected ${NODE_VERSION})."
  exit 1
fi

if [ ! -f package-lock.json ]; then
  echo "❌ G0 FAILED: package-lock.json missing."
  exit 1
fi

LOCKFILE_SHA256="$(node -e "const c=require('node:crypto'),f=require('node:fs');console.log(c.createHash('sha256').update(f.readFileSync('package-lock.json')).digest('hex'))")"
CANDIDATE_VERSION="$(node -e "const f=require('node:fs');console.log(JSON.parse(f.readFileSync('package.json','utf8')).version)")"

# 3. Compose tag & placeholder digest hygiene (no Docker daemon required)
if grep -nE 'image:\s+\S+:latest\b' docker-compose.yml docker-compose.gateway.yml; then
  echo "❌ G0 FAILED: Floating :latest image reference detected in Compose configuration."
  exit 1
fi

if grep -nE '@sha256:0{64}\b' docker-compose.yml docker-compose.gateway.yml scripts/ci-docker-gate.sh; then
  echo "❌ G0 FAILED: Placeholder all-zero SHA-256 image digest detected."
  exit 1
fi

# 4. Validate CycloneDX and SPDX SBOM JSON documents
if [ ! -s "$CDX_PATH" ]; then
  echo "❌ G0 FAILED: Missing or empty CycloneDX SBOM at ${CDX_PATH}."
  exit 1
fi
if [ ! -s "$SPDX_PATH" ]; then
  echo "❌ G0 FAILED: Missing or empty SPDX SBOM at ${SPDX_PATH}."
  exit 1
fi

SBOM_SUMMARY="$(node -e "
const fs = require('node:fs');
const crypto = require('node:crypto');
const cdxPath = process.argv[1];
const spdxPath = process.argv[2];
const cdxRaw = fs.readFileSync(cdxPath);
const spdxRaw = fs.readFileSync(spdxPath);
const cdx = JSON.parse(cdxRaw.toString('utf8'));
const spdx = JSON.parse(spdxRaw.toString('utf8'));
if (cdx.bomFormat !== 'CycloneDX') {
  console.error('Invalid CycloneDX bomFormat:', cdx.bomFormat);
  process.exit(1);
}
if (typeof spdx.spdxVersion !== 'string' || !spdx.spdxVersion.startsWith('SPDX-')) {
  console.error('Invalid SPDX spdxVersion:', spdx.spdxVersion);
  process.exit(1);
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
console.log(JSON.stringify({
  cyclonedx: {
    path: cdxPath,
    sha256: sha(cdxRaw),
    specVersion: cdx.specVersion ?? null,
    componentCount: Array.isArray(cdx.components) ? cdx.components.length : 0,
  },
  spdx: {
    path: spdxPath,
    sha256: sha(spdxRaw),
    spdxVersion: spdx.spdxVersion,
    packageCount: Array.isArray(spdx.packages) ? spdx.packages.length : 0,
  },
}));
" "$CDX_PATH" "$SPDX_PATH")"

G0_STATUS="passed"
if [ "$GIT_SHA" = "UNAVAILABLE_NO_GIT" ]; then
  G0_STATUS="blocked_no_git"
fi

mkdir -p "$(dirname "$REPORT_PATH")"
REPORT_PATH="$REPORT_PATH" \
CANDIDATE_VERSION="$CANDIDATE_VERSION" \
GIT_SHA="$GIT_SHA" \
NODE_VERSION="$NODE_VERSION" \
LOCKFILE_SHA256="$LOCKFILE_SHA256" \
G0_STATUS="$G0_STATUS" \
SBOM_SUMMARY="$SBOM_SUMMARY" \
node -e "
const fs = require('node:fs');
const report = {
  releaseCandidate: process.env.CANDIDATE_VERSION,
  timestamp: new Date().toISOString(),
  g0: {
    gitSha: process.env.GIT_SHA,
    nodeVersion: process.env.NODE_VERSION,
    lockfileSha256: process.env.LOCKFILE_SHA256,
    composeTagHygiene: 'passed',
    sbom: JSON.parse(process.env.SBOM_SUMMARY),
    status: process.env.G0_STATUS,
  },
};
fs.writeFileSync(process.env.REPORT_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');
"

echo "✓ G0 report written to ${REPORT_PATH} (status=${G0_STATUS}, gitSha=${GIT_SHA})"
