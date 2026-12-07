#!/usr/bin/env bash
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update
apt-get install -y --no-install-recommends \
  git ca-certificates build-essential devscripts equivs file

git clone https://github.com/mpv-player/mpv-build.git /build
cd /build

# dépendances de compilation, d'après debian/control de mpv-build
mk-build-deps -i -t "apt-get -y --no-install-recommends"

# versions stables plutôt que la branche master
./update
./use-mpv-release
./use-ffmpeg-release

./build -j"$(nproc)"

BIN=/build/mpv/build/mpv
test -x "$BIN"

# garde-fou : le décodeur HEVC doit être présent
"$BIN" --vd=help | grep -qi hevc

cp "$BIN" /out/mpv
strip /out/mpv

# Bibliothèques à embarquer : tout sauf la libc, GL/X11/Wayland/audio/accélération
# matérielle, qui doivent venir du système (pilotes, chemins de configuration...)
EXCLUDE='^(ld-linux|linux-vdso|libc\.|libm\.|libdl\.|libpthread\.|librt\.|libutil\.|libresolv\.|libstdc\+\+|libgcc_s|libGL|libEGL|libOpenGL|libgbm|libdrm|libvulkan|libX|libxcb|libwayland|libxkbcommon|libasound|libpulse|libpipewire|libva|libvdpau|libudev|libsystemd|libdbus|libselinux|libfontconfig|libfreetype)'

: > /tmp/system-libs.txt
ldd "$BIN" | awk '/=> \//{print $1, $3}' | while read -r name path; do
  if [[ "$name" =~ $EXCLUDE ]]; then
    echo "$name" >> /tmp/system-libs.txt
  else
    cp -L "$path" /out/lib/
  fi
done

# traçabilité : versions exactes compilées + libs attendues sur la machine
{
  echo "Compilé le : $(date -u +%F)"
  echo "Conteneur  : $(. /etc/os-release && echo "$PRETTY_NAME")"
  echo
  "$BIN" --version
  for d in mpv ffmpeg libass libplacebo; do
    echo "$d : $(git -C /build/$d rev-parse HEAD)"
  done
  echo
  echo "Bibliothèques fournies par le système (doivent exister sur la machine) :"
  sort -u /tmp/system-libs.txt
} > /out/BUILD-INFO.txt