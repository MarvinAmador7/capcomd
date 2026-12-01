#!/bin/sh
# Builds the capcomd app (the window and the menu bar item in one Dock app) as a signed macOS app bundle:
# apps/menubar/build/capcomd.app (gitignored). The app carries its own capcomd (the single executable for its
# architecture, at Contents/Resources/bin/capcomd), so the app, its engine and the `capcomd` command are one version.
#
#   apps/menubar/scripts/build-app.sh                     release build for this Mac's architecture, with its capcomd
#   apps/menubar/scripts/build-app.sh --debug             debug build (a debugger can attach)
#   apps/menubar/scripts/build-app.sh --arch arm64 --arch x64 --cli-dir dist --zip
#                                                         what a release ships: one app per architecture, each with
#                                                         that architecture's capcomd from dist/capcomd-darwin-<arch>,
#                                                         as build/capcomd-app-<version>-<arch>.zip and its .sha256
#   apps/menubar/scripts/build-app.sh --no-cli            the app alone (it then finds an installed capcomd)
#   apps/menubar/scripts/build-app.sh --no-cli --universal --zip   the app alone, arm64 + x86_64 in one binary
#
# Without --cli-dir, each architecture's capcomd is built here (scripts/build-binary.ts, into build/cli). With one
# architecture the app is build/capcomd.app; with several, build/<arch>/capcomd.app.
# CAPCOMD_SIGN_IDENTITY picks the code-signing identity (a name or part of one, as `codesign --sign` takes it).
# Without it the app is signed ad hoc, which macOS treats as a new app on every build: the Keychain asks again for
# the capcomd token after each rebuild. A stable identity keeps "Always Allow" working across rebuilds. Needs Xcode
# or the Command Line Tools (swift, codesign, iconutil, lipo, ditto) and Bun (the icon is drawn by scripts/gen-icon.ts).
set -eu

usage() { sed -n '2,21s/^# \{0,1\}//p' "$0"; }
config=release
universal=
zip=
cli=1
cli_dir=
want_archs=
while [ $# -gt 0 ]; do
  case $1 in
    --debug) config=debug ;;
    --release) config=release ;;
    --universal) universal=1 ;;
    --zip) zip=1 ;;
    --no-cli) cli= ;;
    --cli-dir) [ $# -ge 2 ] || { echo "build-app.sh: --cli-dir needs a directory" >&2; exit 2; }; cli_dir=$2; shift ;;
    --arch)
      [ $# -ge 2 ] || { echo "build-app.sh: --arch needs arm64 or x64" >&2; exit 2; }
      case $2 in arm64) a=arm64 ;; x64|x86_64) a=x86_64 ;; *) echo "build-app.sh: unknown architecture $2 (arm64, x64)" >&2; exit 2 ;; esac
      case " $want_archs " in *" $a "*) ;; *) want_archs="$want_archs $a" ;; esac
      shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "build-app.sh: unknown option $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done
want_archs=${want_archs# }

[ "$(uname -s)" = Darwin ] || { echo "build-app.sh: the app bundle is macOS only" >&2; exit 1; }
menubar=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$menubar/../.." && pwd)
pkg="$menubar/app"
out="$menubar/build"
app="$out/capcomd.app"
# One app. Its bundle id is new (the menu bar app was dev.capcomd.menubar, the desktop app dev.capcomd.desktop): the
# Keychain token is found by service and account, not by app, so it stays readable, and the app copies the old apps'
# preferences once (Preferences.migrate in CapcomdApp/App.swift).
bundle_id=dev.capcomd.app
product=CapcomdApp
host=$(uname -m)
# The architectures packaged (each its own app): --arch, else this Mac's. A universal app holds both in one binary and
# can't carry one capcomd, so it is built only without one.
if [ -n "$universal" ]; then
  [ -z "$cli" ] || { echo "build-app.sh: a universal app can't carry its capcomd (one per architecture): use --arch arm64 --arch x64, or --no-cli" >&2; exit 2; }
  [ -z "$want_archs" ] || { echo "build-app.sh: --universal and --arch don't go together" >&2; exit 2; }
  packages=universal
  archs="arm64 x86_64"
else
  packages=${want_archs:-$host}
  archs=$packages
fi
# The release's name for an architecture (the CLI's: capcomd-darwin-arm64, capcomd-darwin-x64).
asset_arch() { if [ "$1" = x86_64 ]; then echo x64; else echo "$1"; fi; }

bun=${BUN_BIN:-$(command -v bun || true)}
[ -n "$bun" ] || bun="$HOME/.bun/bin/bun"
[ -x "$bun" ] || { echo "build-app.sh: Bun not found (install it, or set BUN_BIN)" >&2; exit 1; }

# The app's version is the repo's (package.json); the build number counts commits, so every commit's build is higher.
version=$(plutil -extract version raw -o - "$repo/package.json")
build=$(git -C "$repo" rev-list --count HEAD 2>/dev/null || echo 1)

# Release builds turn off cross-module optimization: with it, Swift 6.4's optimizer crashes deserializing a
# CapcomdStore function into the app target (PerformanceSILLinker, CapcomdStore.WindowFit.fitted). Speed doesn't need it.
set --
if [ "$config" = release ]; then set -- -Xswiftc -disable-cmo; fi
# Another architecture than this Mac's is one build for both (`--arch arm64 --arch x86_64`), thinned per app below:
# SwiftPM builds the build tools its plugins run (the OpenAPI generator) for this Mac and the product as one universal
# binary. A single-arch build for the other architecture doesn't work: it builds the generator for that architecture
# and can't run it without Rosetta.
if [ "$archs" != "$host" ]; then set -- "$@" --arch arm64 --arch x86_64; fi
echo "==> swift build -c $config --product $product ($archs)"
swift build -c "$config" --product "$product" --package-path "$pkg" "$@"
bin=$(swift build -c "$config" --package-path "$pkg" "$@" --show-bin-path)
lipo "$bin/$product" -verify_arch $archs || { echo "build-app.sh: $product lacks one of: $archs" >&2; exit 1; }

# Each architecture's capcomd: from --cli-dir (the release's dist/), else built here.
if [ -n "$cli" ]; then
  if [ -z "$cli_dir" ]; then
    cli_dir="$out/cli"
    for a in $packages; do
      echo "==> capcomd for darwin-$(asset_arch "$a") (scripts/build-binary.ts)"
      (cd "$repo" && "$bun" scripts/build-binary.ts --target "darwin-$(asset_arch "$a")" --outdir "$cli_dir")
    done
  fi
  for a in $packages; do
    c="$cli_dir/capcomd-darwin-$(asset_arch "$a")"
    [ -f "$c" ] || { echo "build-app.sh: no $c (build it with scripts/build-binary.ts --target darwin-$(asset_arch "$a"))" >&2; exit 1; }
    [ "$(lipo -archs "$c")" = "$a" ] || { echo "build-app.sh: $c is $(lipo -archs "$c"), not $a" >&2; exit 1; }
  done
fi

mkdir -p "$out"
rm -rf "$out/.partial" "$out/AppIcon.iconset"
mkdir -p "$out/.partial"
echo "==> icon"
"$bun" "$menubar/scripts/gen-icon.ts" "$out/AppIcon.iconset"
iconutil -c icns "$out/AppIcon.iconset" -o "$out/.partial/AppIcon.icns"
rm -rf "$out/AppIcon.iconset"

identity=${CAPCOMD_SIGN_IDENTITY:-}
if [ -n "$identity" ]; then signed="with CAPCOMD_SIGN_IDENTITY"; else identity=-; signed="ad hoc"; fi

# One app per architecture (or the one universal app); the loop's body isn't indented.
for target in $packages; do
if [ "$target" = universal ]; then slices="arm64 x86_64"; name=""; else slices=$target; name=$(asset_arch "$target"); fi
stage="$out/.partial/${name:-app}/capcomd.app"
mkdir -p "$stage/Contents/MacOS" "$stage/Contents/Resources"
exe="$stage/Contents/MacOS/$product"
if [ "$target" != universal ] && [ "$(lipo -archs "$bin/$product")" != "$target" ]; then
  lipo "$bin/$product" -thin "$target" -output "$exe"
else
  cp "$bin/$product" "$exe"
fi
for arch in $slices; do
  lipo "$exe" -verify_arch "$arch" || { echo "build-app.sh: $product has no $arch slice" >&2; exit 1; }
done
printf 'APPL????' > "$stage/Contents/PkgInfo"

# SwiftPM resource bundles (Bundle.module) go in Contents/Resources, where the generated accessor looks inside an
# app. None of the app's targets has resources today; test targets' bundles are skipped.
for b in "$bin"/*.bundle; do
  [ -e "$b" ] || continue
  case $(basename "$b") in *Tests.bundle) continue ;; esac
  cp -R "$b" "$stage/Contents/Resources/"
done

# Swift back-deployment libraries the binary links through @rpath (libswiftCompatibilitySpan on macOS 14 and 15) go
# in Contents/Frameworks. macOS 26 and later have them in /usr/lib/swift, the first rpath, so theirs are used there.
# The toolchain's copies are universal; each one must hold every architecture the app is built for.
otool -L "$exe" | sed -n 's|^[[:space:]]*@rpath/\([^ ]*\.dylib\).*|\1|p' | sort -u | while read -r lib; do
  found=
  for dir in $(otool -l "$exe" | sed -n 's|^ *path \(/[^ ]*\) (offset.*|\1|p' | awk '!seen[$0]++'); do
    [ "$dir" = /usr/lib/swift ] && continue
    if [ -f "$dir/$lib" ]; then found="$dir/$lib"; break; fi
  done
  [ -n "$found" ] || { echo "build-app.sh: $lib (linked through @rpath) not found in the toolchain" >&2; exit 1; }
  for arch in $slices; do
    lipo "$found" -verify_arch "$arch" || { echo "build-app.sh: $found has no $arch slice" >&2; exit 1; }
  done
  mkdir -p "$stage/Contents/Frameworks"
  cp "$found" "$stage/Contents/Frameworks/$lib"
done
if [ -d "$stage/Contents/Frameworks" ]; then
  install_name_tool -add_rpath @executable_path/../Frameworks "$exe" 2>/dev/null
fi

cp "$out/.partial/AppIcon.icns" "$stage/Contents/Resources/AppIcon.icns"

# The app's capcomd: Contents/Resources/bin/capcomd (CapcomdStore/BundledCLI.swift finds it there), the path the login
# service runs, which stays put when the app is updated in place.
if [ -n "$cli" ]; then
  mkdir -p "$stage/Contents/Resources/bin"
  cp "$cli_dir/capcomd-darwin-$name" "$stage/Contents/Resources/bin/capcomd"
  chmod 755 "$stage/Contents/Resources/bin/capcomd"
fi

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
	<string>14.0</string>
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
if [ "$signed" = "ad hoc" ]; then echo "==> codesign (ad hoc; set CAPCOMD_SIGN_IDENTITY to keep Keychain access across rebuilds)"
else echo "==> codesign (identity from CAPCOMD_SIGN_IDENTITY)"; fi
# Inside out: the libraries and the bundled capcomd first, then the app, whose seal covers them. The capcomd (a Bun
# single executable) runs re-signed; notarized, it will need the hardened runtime and Bun's JIT entitlements.
for f in "$stage"/Contents/Frameworks/*.dylib "$stage/Contents/Resources/bin/capcomd"; do
  # shellcheck disable=SC2086 # sign_flags is a list
  if [ -e "$f" ]; then codesign --force $sign_flags --sign "$identity" "$f"; fi
done
# shellcheck disable=SC2086
codesign --force $sign_flags --sign "$identity" "$stage"
codesign --verify --deep --strict "$stage"

# The app and its capcomd are one version: checked here when this Mac can run it (apps/menubar/scripts/check-app-zip.sh
# checks the zip on a Mac of its architecture in the release).
if [ -n "$cli" ]; then
  if [ "$target" = "$host" ]; then
    said=$(env -i HOME="$out/.partial" PATH=/usr/bin:/bin CAPCOMD_NO_CONFIG=1 "$stage/Contents/Resources/bin/capcomd" --version)
    [ "$said" = "capcomd $version" ] || { echo "build-app.sh: the app is $version, its capcomd says \"$said\"" >&2; exit 1; }
  else
    echo "    (this Mac can't run $target: check-app-zip.sh checks its capcomd's version on a Mac that can)"
  fi
fi

# shellcheck disable=SC2086 # a list
if [ "$(echo $packages | wc -w)" -eq 1 ]; then app="$out/capcomd.app"; else app="$out/$name/capcomd.app"; mkdir -p "$out/$name"; fi
rm -rf "$app"
mv "$stage" "$app"
echo "==> $app"
echo "    capcomd $version ($build), $config, $(lipo -archs "$app/Contents/MacOS/$product"), signed $signed$( [ -n "$cli" ] && echo ", with its capcomd")"

if [ -n "$zip" ]; then
  # ditto keeps the bundle's symlinks, permissions and signature; --keepParent puts capcomd.app at the zip's top.
  # With its capcomd the zip is per architecture; without, the app alone, as before.
  if [ -n "$cli" ]; then zname="capcomd-app-$version-$name.zip"; else zname="capcomd-app-$version.zip"; fi
  zip_path="$out/$zname"
  rm -f "$zip_path" "$zip_path.sha256"
  ditto -c -k --keepParent "$app" "$zip_path"
  (cd "$out" && shasum -a 256 "$zname" > "$zname.sha256")
  echo "==> $zip_path ($(du -h "$zip_path" | cut -f1 | tr -d ' '))"
  echo "    $(cat "$zip_path.sha256")"
fi
done
rm -rf "$out/.partial"
