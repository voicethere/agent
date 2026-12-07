#!/usr/bin/env bash
# Tests that publish-image.yml digest artifacts are per image. release.yml calls it once
# per image in one run; artifacts belong to that run, so shared names would collide and a
# merge could pick up the other image's digests.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WF="$HERE/../../.github/workflows/publish-image.yml"
FAILS=0

check() { # name expect(found|absent) mode(-F|-E) pattern
  local name="$1" expect="$2" mode="$3" pat="$4" found=absent
  grep -q "$mode" -- "$pat" "$WF" && found=found
  if [ "$found" = "$expect" ]; then echo "ok   $name"; else echo "FAIL $name ($found, want $expect)"; FAILS=$((FAILS + 1)); fi
}

# shellcheck disable=SC2016
{
check "digest artifacts are per image: upload name" found -F 'name: digests-${{ env.IMAGE_SLUG }}-${{ env.PLATFORM_PAIR }}'
check "digest artifacts are per image: download pattern" found -F 'pattern: digests-${{ steps.slug.outputs.slug }}-linux-*'
check "digest artifacts are per image: no shared pattern" absent -E 'pattern: digests-\*$'
}

[ "$FAILS" -eq 0 ] || { echo "$FAILS failure(s)"; exit 1; }
echo "all passed"
