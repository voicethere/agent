#!/usr/bin/env bash
# Fails if a workflow sets up QEMU. Release images run npm ci and Node at build time, and
# Node under QEMU user-mode emulation crashes at random (exit 132, "Illegal instruction").
# Build each architecture on a native runner instead: .github/workflows/publish-image.yml.
# Usage: check-no-qemu-image-builds.sh [workflows-dir]
set -euo pipefail

DIR="${1:-.github/workflows}"
hits="$(grep -nE '^[^#]*(docker/setup-qemu-action|tonistiigi/binfmt|multiarch/qemu-user-static)' \
  "$DIR"/*.yml "$DIR"/*.yaml 2>/dev/null || true)"
if [ -n "$hits" ]; then
  echo "check-no-qemu-image-builds: QEMU emulation found in workflows:" >&2
  echo "$hits" >&2
  echo "Build each platform on a native runner via .github/workflows/publish-image.yml." >&2
  exit 1
fi
echo "check-no-qemu-image-builds: ok ($DIR)"
