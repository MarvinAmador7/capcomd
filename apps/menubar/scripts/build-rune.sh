#!/bin/sh
# Print the standalone desktop executable path. Cargo logs to stderr.
set -eu
cd "$(dirname "$0")/../rune"
profile=${1:-debug}
flags=
case "$profile" in
  debug) ;;
  release) flags=--release ;;
  *) echo "expected debug or release" >&2; exit 2 ;;
esac
export CARGO_TARGET_DIR="$PWD/target"
export MACOSX_DEPLOYMENT_TARGET=26.0
product=CapcomdApp
if [ -n "${2:-}" ]; then
  for cpu in aarch64 x86_64; do
    cargo build --locked $flags --target "$cpu-apple-darwin"
  done
  mkdir -p "target/universal/$profile"
  lipo -create "target/aarch64-apple-darwin/$profile/$product" "target/x86_64-apple-darwin/$profile/$product" -output "target/universal/$profile/$product"
  dir="$PWD/target/universal/$profile"
else
  cargo build --locked $flags
  dir="$PWD/target/$profile"
fi

echo "$dir/$product"
