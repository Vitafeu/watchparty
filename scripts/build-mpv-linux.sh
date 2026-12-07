#!/usr/bin/env bash
# Compile mpv (ffmpeg, libass, libplacebo statiques) dans un conteneur Debian,
# puis dépose mpv et ses bibliothèques dans vendor/mpv-linux/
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
echo "✔ mpv prêt dans vendor/mpv-linux/"
echo "  Étape suivante : node scripts/check-vendor.mjs linux --update"