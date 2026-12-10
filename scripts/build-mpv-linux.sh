#!/usr/bin/env bash
# Builds mpv (static ffmpeg, libass, libplacebo) in a Debian container,
# then puts mpv and its libraries in vendor/mpv-linux/
set -euo pipefail

cd "$(dirname "$0")/.."
OUT="$PWD/vendor/mpv-linux"

rm -rf "$OUT"
mkdir -p "$OUT/lib"

podman run --rm \
  -v "$OUT":/out:Z \
  -v "$PWD/scripts/mpv-container-build.sh":/build.sh:ro,Z \
  docker.io/library/debian:trixie \
  bash /build.sh

echo
echo "✔ mpv ready in vendor/mpv-linux/"
echo "  Next step: node scripts/check-vendor.mjs linux --update"