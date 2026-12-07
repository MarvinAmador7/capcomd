#!/usr/bin/env bash
# The fast suite with HOME pointing at a decoy home: a ~/.capcomd with a config, a user profile and state, as a developer
# has. The suite must pass with zero failures: no test may read the user's real home (tests/helpers/guard.ts).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
decoy="$(mktemp -d "${TMPDIR:-/tmp}/capcomd-poisoned-home-XXXXXX")"
trap 'rm -rf "$decoy"' EXIT
mkdir -p "$decoy/.capcomd/profiles" "$decoy/.capcomd/state"
echo '{"CAPCOMD_SANDBOX":"docker"}' > "$decoy/.capcomd/config.json"
printf 'name: decoy\nagent: claude\n' > "$decoy/.capcomd/profiles/decoy.yaml"
echo '{}' > "$decoy/.capcomd/state/auths.json"
echo '{}' > "$decoy/.capcomd/harness-state.json"
cd "$root"
HOME="$decoy" bun run test:fast
