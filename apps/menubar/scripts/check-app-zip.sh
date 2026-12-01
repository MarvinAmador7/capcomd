#!/bin/sh
# Checks a release zip of the app (build-app.sh --zip with its capcomd): unpacked as a user unpacks it, the app is
# VERSION and dev.capcomd.app, its signature holds, the app and its capcomd are ARCH, and that capcomd runs and says
# `capcomd VERSION`. Its version must be the app's: the release fails otherwise. Run it on a Mac of the zip's
# architecture (the release does, for arm64 and x64); the capcomd runs with a throwaway HOME and touches nothing else.
#
#   apps/menubar/scripts/check-app-zip.sh build/capcomd-app-0.15.0-arm64.zip 0.15.0
set -eu

[ $# -eq 2 ] || { sed -n '2,7s/^# \{0,1\}//p' "$0" >&2; exit 2; }
zip=$1
version=$2
fail() { echo "check-app-zip.sh: $*" >&2; exit 1; }

[ -f "$zip" ] || fail "no $zip"
case $(basename "$zip") in
  "capcomd-app-$version-arm64.zip") arch=arm64 ;;
  "capcomd-app-$version-x64.zip") arch=x86_64 ;;
  *) fail "$(basename "$zip") isn't capcomd-app-$version-<arm64|x64>.zip" ;;
esac
if [ -f "$zip.sha256" ]; then (cd "$(dirname "$zip")" && shasum -a 256 -c "$(basename "$zip").sha256" >/dev/null) || fail "$zip doesn't match its .sha256"; fi

tmp=$(mktemp -d "${TMPDIR:-/tmp}/capcomd-app-check.XXXXXX")
trap 'rm -rf "$tmp"' EXIT INT TERM
ditto -x -k "$zip" "$tmp/unpacked"
app="$tmp/unpacked/capcomd.app"
[ -d "$app" ] || fail "the zip has no capcomd.app at its top"
plist="$app/Contents/Info.plist"
[ "$(plutil -extract CFBundleShortVersionString raw -o - "$plist")" = "$version" ] || fail "the app isn't $version"
[ "$(plutil -extract CFBundleIdentifier raw -o - "$plist")" = dev.capcomd.app ] || fail "the app isn't dev.capcomd.app"
codesign --verify --deep --strict "$app" || fail "the app's signature doesn't hold"

exe="$app/Contents/MacOS/CapcomdApp"
cli="$app/Contents/Resources/bin/capcomd"
[ "$(lipo -archs "$exe")" = "$arch" ] || fail "the app is $(lipo -archs "$exe"), not $arch"
[ -x "$cli" ] || fail "the app has no capcomd at Contents/Resources/bin/capcomd"
[ "$(lipo -archs "$cli")" = "$arch" ] || fail "its capcomd is $(lipo -archs "$cli"), not $arch"
codesign --verify --strict "$cli" || fail "its capcomd's signature doesn't hold"

[ "$(uname -m)" = "$arch" ] || fail "this Mac is $(uname -m): run this on an $arch Mac to run its capcomd"
mkdir -p "$tmp/home"
said=$(env -i HOME="$tmp/home" CAPCOMD_HOME="$tmp/home/.capcomd" PATH=/usr/bin:/bin CAPCOMD_NO_CONFIG=1 "$cli" --version) || fail "its capcomd didn't run"
[ "$said" = "capcomd $version" ] || fail "the app is $version, its capcomd says \"$said\""
echo "ok: $(basename "$zip"): capcomd.app $version ($arch), its capcomd says \"$said\", signature holds"
