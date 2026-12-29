#!/bin/sh
# Builds the capcomd app (the window and the menu bar item in one Dock app) as a signed macOS app bundle:
# apps/menubar/build/capcomd.app (gitignored).
#
#   apps/menubar/scripts/build-app.sh                     release build for this Mac's architecture
#   apps/menubar/scripts/build-app.sh --debug             debug build (a debugger can attach)
#   apps/menubar/scripts/build-app.sh --universal --zip   what a release ships: arm64 + x86_64, then
#                                                         build/capcomd-app-<version>.zip and its .sha256
#
# CAPCOMD_SIGN_IDENTITY picks the code-signing identity (a name or part of one, as `codesign --sign` takes it).
# Without it the app is signed ad hoc. Requires Command Line Tools, Rust with Cargo and Bun.
set -eu

usage() { sed -n '2,13s/^# \{0,1\}//p' "$0"; }
config=release
universal=
zip=
for arg in "$@"; do
  case $arg in
    --debug) config=debug ;;
    --release) config=release ;;
    --universal) universal=1 ;;
    --zip) zip=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "build-app.sh: unknown option $arg" >&2; usage >&2; exit 2 ;;
  esac
done

[ "$(uname -s)" = Darwin ] || { echo "build-app.sh: the app bundle is macOS only" >&2; exit 1; }
menubar=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$menubar/../.." && pwd)
out="$menubar/build"
app="$out/capcomd.app"
bundle_id=dev.capcomd.app
product=CapcomdApp
archs=$(uname -m)
if [ -n "$universal" ]; then archs="arm64 x86_64"; fi

bun=${BUN_BIN:-$(command -v bun || true)}
[ -n "$bun" ] || bun="$HOME/.bun/bin/bun"
[ -x "$bun" ] || { echo "build-app.sh: Bun not found (install it, or set BUN_BIN)" >&2; exit 1; }

# The app's version is the repo's (package.json); the build number counts commits, so every commit's build is higher.
version=$(plutil -extract version raw -o - "$repo/package.json")
build=$(git -C "$repo" rev-list --count HEAD 2>/dev/null || echo 1)

echo "==> Rune desktop ($config, $archs)"
binary=$(CAPCOMD_APP_VERSION="$version" "$menubar/scripts/build-rune.sh" "$config" "$universal")

mkdir -p "$out"
stage="$out/.partial/capcomd.app"
rm -rf "$out/.partial" "$out/AppIcon.iconset"
mkdir -p "$stage/Contents/MacOS" "$stage/Contents/Resources"
exe="$stage/Contents/MacOS/$product"
cp "$binary" "$exe"
for arch in $archs; do
  lipo "$exe" -verify_arch "$arch" || { echo "build-app.sh: $product has no $arch slice" >&2; exit 1; }
done
printf 'APPL????' > "$stage/Contents/PkgInfo"

echo "==> icon"
"$bun" "$menubar/scripts/gen-icon.ts" "$out/AppIcon.iconset"
iconutil -c icns "$out/AppIcon.iconset" -o "$stage/Contents/Resources/AppIcon.icns"
rm -rf "$out/AppIcon.iconset"

cat > "$stage/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDevelopmentRegion</key>
	<string>en</string>
	<key>CFBundleDisplayName</key>
	<string>capcomd</string>
	<key>CFBundleExecutable</key>
	<string>$product</string>
	<key>CFBundleIconFile</key>
	<string>AppIcon</string>
	<key>CFBundleIdentifier</key>
	<string>$bundle_id</string>
	<key>CFBundleInfoDictionaryVersion</key>
	<string>6.0</string>
	<key>CFBundleName</key>
	<string>capcomd</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>CFBundleShortVersionString</key>
	<string>$version</string>
	<key>CFBundleVersion</key>
	<string>$build</string>
	<key>LSApplicationCategoryType</key>
	<string>public.app-category.developer-tools</string>
	<key>LSMinimumSystemVersion</key>
	<string>26.0</string>
	<key>NSHighResolutionCapable</key>
	<true/>
	<key>NSHumanReadableCopyright</key>
	<string>Copyright © 2026 Marvin Amador Campos. MIT License.</string>
</dict>
</plist>
PLIST
plutil -lint -s "$stage/Contents/Info.plist"

# Signing. Today the app is signed ad hoc, or with CAPCOMD_SIGN_IDENTITY, without the hardened runtime: it only matters
# for notarization, and its library validation would refuse an embedded back-deployment library under an ad hoc
# signature. No entitlements: the app isn't sandboxed and needs none. The identity itself is never echoed.
#
# Developer ID and notarization go here, switched on by the environment (the release workflow's secrets), once there
# is a Developer ID. Not implemented yet; CAPCOMD_NOTARIZE=1 refuses until it is. What it will take:
#   1. CAPCOMD_SIGN_IDENTITY="Developer ID Application: …" (a certificate imported into a temporary keychain in CI);
#   2. sign_flags="--options runtime --timestamp" (hardened runtime, a secure timestamp), the Frameworks dylibs first;
#      with library validation on, an embedded dylib must carry the same Team ID (it does once re-signed here);
#   3. after the zip below: xcrun notarytool submit "$zip_path" --wait, with an App Store Connect API key
#      (--key, --key-id, --issuer from secrets) or --keychain-profile;
#   4. xcrun stapler staple "$app", then zip it again (the stapled ticket is inside the bundle) and redo the .sha256;
#   5. drop the cask's "Open Anyway" caveat (scripts/homebrew-cask.ts).
if [ -n "${CAPCOMD_NOTARIZE:-}" ]; then
  echo "build-app.sh: notarization isn't set up yet (see the comment above CAPCOMD_NOTARIZE in this script)" >&2
  exit 1
fi
sign_flags="--timestamp=none"
xattr -cr "$stage"
identity=${CAPCOMD_SIGN_IDENTITY:-}
if [ -n "$identity" ]; then
  echo "==> codesign (identity from CAPCOMD_SIGN_IDENTITY)"
  signed="with CAPCOMD_SIGN_IDENTITY"
else
  echo "==> codesign (ad hoc)"
  identity=-
  signed="ad hoc"
fi
for lib in "$stage"/Contents/Frameworks/*.dylib; do
  # shellcheck disable=SC2086 # sign_flags is a list
  if [ -e "$lib" ]; then codesign --force $sign_flags --sign "$identity" "$lib"; fi
done
# shellcheck disable=SC2086
codesign --force $sign_flags --sign "$identity" "$stage"
codesign --verify --deep --strict "$stage"

rm -rf "$app"
mv "$stage" "$app"
rmdir "$out/.partial"
echo "==> $app"
echo "    capcomd $version ($build), $config, $(lipo -archs "$app/Contents/MacOS/$product"), signed $signed"

if [ -n "$zip" ]; then
  # ditto keeps the bundle's symlinks, permissions and signature; --keepParent puts capcomd.app at the zip's top.
  name="capcomd-app-$version.zip"
  zip_path="$out/$name"
  rm -f "$zip_path" "$zip_path.sha256"
  ditto -c -k --keepParent "$app" "$zip_path"
  (cd "$out" && shasum -a 256 "$name" > "$name.sha256")
  echo "==> $zip_path"
  echo "    $(cat "$zip_path.sha256")"
fi
