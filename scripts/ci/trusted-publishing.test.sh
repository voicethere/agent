#!/usr/bin/env bash
# Guard: publishing workflows authenticate to npm by OIDC trusted publishing only.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FILES=(.github/workflows/release.yml)

check_file() {
  local f="$1" rc=0
  for bad in 'secrets.NPM_TOKEN' '_authToken' 'NODE_AUTH_TOKEN' 'npm whoami'; do
    if grep -qF -- "$bad" "$f"; then
      echo "FAIL $f: contains $bad" >&2
      rc=1
    fi
  done
  if ! grep -qE 'id-token:[[:space:]]*write' "$f"; then
    echo "FAIL $f: missing 'id-token: write'" >&2
    rc=1
  fi
  if ! grep -qF 'npm@^11.21.0' "$f"; then
    echo "FAIL $f: missing npm@^11.21.0 install" >&2
    rc=1
  fi
  return $rc
}

for rel in "${FILES[@]}"; do
  check_file "$ROOT/$rel"
  echo "ok $rel"
done

# Self-check: the guard must fail when a token comes back.
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
cp "$ROOT/${FILES[0]}" "$TMP"
echo '          NPM_TOKEN: ${{ secrets.NPM_TOKEN }}' >> "$TMP"
if check_file "$TMP" 2>/dev/null; then
  echo "FAIL self-check: guard accepted a workflow with secrets.NPM_TOKEN" >&2
  exit 1
fi
echo "ok self-check"
