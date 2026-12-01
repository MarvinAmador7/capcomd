#!/bin/sh
# SPIKE (spike/sparkle-updater, not for merge): the release workflow's Sparkle feed step, as a script.
#
#   scripts/sparkle-feed.sh <version> <capcomd-app-X.Y.Z.zip> <feed-dir> [<notes.md>]
#
# Adds the app zip as an item of <feed-dir>/appcast.xml (made if missing) and signs both: the zip's EdDSA signature
# goes in the item's enclosure, and the whole feed is signed too (the app sets SURequireSignedFeed). A version with a
# prerelease part (X.Y.Z-rc.N, -beta.N, -alpha.N) goes on the "beta" channel; a stable one on the default channel,
# which every client sees. Release notes: <notes.md>, else `bun scripts/release-notes.ts vX.Y.Z` (Markdown, embedded).
#
# Environment:
#   SPARKLE_ED_PRIVATE_KEY  the private EdDSA key, base64 (a GitHub secret in CI; never a file in the repository)
#   SPARKLE_BIN             the folder with Sparkle's generate_appcast and sign_update (the release's bin/)
#   DOWNLOAD_URL_PREFIX     where the zip is downloaded from, ending in / (default: the GitHub release's download URL)
#   SPARKLE_MAX_VERSIONS    how many items each channel keeps (default 10)
#   SPARKLE_CHANNEL         stable or beta, instead of reading it from the version
set -eu
[ $# -ge 3 ] || { sed -n '2,17s/^# \{0,1\}//p' "$0" >&2; exit 2; }
version=$1 zip=$2 feed=$3 notes=${4:-}
: "${SPARKLE_ED_PRIVATE_KEY:?SPARKLE_ED_PRIVATE_KEY is not set}"
: "${SPARKLE_BIN:?SPARKLE_BIN is not set}"
repo=$(cd "$(dirname "$0")/.." && pwd)
prefix=${DOWNLOAD_URL_PREFIX:-https://github.com/MarvinAmador7/capcomd/releases/download/v$version/}
name=$(basename "$zip")
[ "$name" = "capcomd-app-$version.zip" ] || { echo "sparkle-feed: expected capcomd-app-$version.zip, got $name" >&2; exit 1; }

case $version in *-*) channel=beta ;; *) channel= ;; esac
# SPARKLE_CHANNEL=stable|beta overrides it (the spike's fake versions all have a "-spike" suffix).
case ${SPARKLE_CHANNEL:-} in stable) channel= ;; beta) channel=beta ;; esac

work=$(mktemp -d "${TMPDIR:-/tmp}/sparkle-feed.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$feed"
[ -f "$feed/appcast.xml" ] && cp "$feed/appcast.xml" "$work/appcast.xml"
cp "$zip" "$work/$name"
# generate_appcast takes an archive's notes from a file next to it with the same name (.md: Markdown).
if [ -n "$notes" ]; then cp "$notes" "$work/${name%.zip}.md"
else (cd "$repo" && bun scripts/release-notes.ts "v$version") > "$work/${name%.zip}.md"; fi

# The key goes in on stdin (--ed-key-file -): never on a command line, never in a file.
set -- --ed-key-file - --download-url-prefix "$prefix" --embed-release-notes --maximum-versions "${SPARKLE_MAX_VERSIONS:-10}" --maximum-deltas 0
[ -n "$channel" ] && set -- "$@" --channel "$channel"
printf '%s' "$SPARKLE_ED_PRIVATE_KEY" | "$SPARKLE_BIN/generate_appcast" "$@" "$work"

# Check what we publish: the feed's own signature, and the zip's against its enclosure.
printf '%s' "$SPARKLE_ED_PRIVATE_KEY" | "$SPARKLE_BIN/sign_update" --verify --ed-key-file - "$work/appcast.xml"
sig=$(sed -n "/$name/,/\/>/s/.*sparkle:edSignature=\"\([^\"]*\)\".*/\1/p" "$work/appcast.xml" | head -1)
[ -n "$sig" ] || { echo "sparkle-feed: no edSignature for $name in the appcast" >&2; exit 1; }
printf '%s' "$SPARKLE_ED_PRIVATE_KEY" | "$SPARKLE_BIN/sign_update" --verify --ed-key-file - "$work/$name" "$sig"

cp "$work/appcast.xml" "$feed/appcast.xml"
echo "==> $feed/appcast.xml: $version${channel:+ (channel $channel)}"
