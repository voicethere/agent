#!/usr/bin/env bash
# Tests for check-no-qemu-image-builds.sh.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/check-no-qemu-image-builds.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FAILS=0

expect() { # name want-exit dir
  local name="$1" want="$2" dir="$3" got
  bash "$SCRIPT" "$dir" >/dev/null 2>&1
  got=$?
  if [ "$got" -eq "$want" ]; then echo "ok   $name"; else echo "FAIL $name (exit $got, want $want)"; FAILS=$((FAILS + 1)); fi
}

mkdir -p "$TMP/clean" "$TMP/qemu" "$TMP/binfmt" "$TMP/comment"
cat > "$TMP/clean/a.yml" <<'YML'
jobs:
  b:
    runs-on: ubuntu-24.04-arm
    steps:
      - uses: docker/setup-buildx-action@v3
YML
cat > "$TMP/qemu/a.yml" <<'YML'
jobs:
  b:
    steps:
      - uses: docker/setup-qemu-action@v3
      - uses: docker/build-push-action@v6
        with:
          platforms: linux/amd64,linux/arm64
YML
cat > "$TMP/binfmt/a.yaml" <<'YML'
jobs:
  b:
    steps:
      - run: docker run --privileged --rm tonistiigi/binfmt --install arm64
YML
cat > "$TMP/comment/a.yml" <<'YML'
# No docker/setup-qemu-action here: see publish-image.yml.
jobs: {}
YML

expect "native runners pass" 0 "$TMP/clean"
expect "setup-qemu-action fails" 1 "$TMP/qemu"
expect "binfmt install in a .yaml fails" 1 "$TMP/binfmt"
expect "comment mention passes" 0 "$TMP/comment"
expect "repo workflows pass" 0 "$HERE/../../.github/workflows"

[ "$FAILS" -eq 0 ] || { echo "$FAILS failure(s)"; exit 1; }
echo "all passed"
