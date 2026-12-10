#!/usr/bin/env bash
# Runs inside the Debian container started by build-mpv-linux.sh: builds mpv with
# mpv-build, then copies the binary and the libraries to bundle into /out.
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update
apt-get install -y --no-install-recommends \
  git ca-certificates build-essential devscripts equivs file

git clone https://github.com/mpv-player/mpv-build.git /build
cd /build

# Build dependencies, from mpv-build's debian/control
mk-build-deps -i -t "apt-get -y --no-install-recommends"

# Stable releases rather than the master branch
./update
./use-mpv-release
./use-ffmpeg-release

./build -j"$(nproc)"

BIN=/build/mpv/build/mpv
test -x "$BIN"

# Safety check: the HEVC decoder must be present
"$BIN" --vd=help | grep -qi hevc

cp "$BIN" /out/mpv
strip /out/mpv

# Libraries to bundle: everything except libc, GL/X11/Wayland/audio/hardware
# acceleration, which must come from the system (drivers, configuration paths...)
EXCLUDE='^(ld-linux|linux-vdso|libc\.|libm\.|libdl\.|libpthread\.|librt\.|libutil\.|libresolv\.|libstdc\+\+|libgcc_s|libGL|libEGL|libOpenGL|libgbm|libdrm|libvulkan|libX|libxcb|libwayland|libxkbcommon|libasound|libpulse|libpipewire|libva|libvdpau|libudev|libsystemd|libdbus|libselinux|libfontconfig|libfreetype)'

: > /tmp/system-libs.txt
ldd "$BIN" | awk '/=> \//{print $1, $3}' | while read -r name path; do
  if [[ "$name" =~ $EXCLUDE ]]; then
    echo "$name" >> /tmp/system-libs.txt
  else
    cp -L "$path" /out/lib/
  fi
done

# Traceability: exact versions built, and libraries expected on the machine
{
  echo "Built on : $(date -u +%F)"
  echo "Container: $(. /etc/os-release && echo "$PRETTY_NAME")"
  echo
  "$BIN" --version
  for d in mpv ffmpeg libass libplacebo; do
    echo "$d : $(git -C /build/$d rev-parse HEAD)"
  done
  echo
  echo "Libraries provided by the system (must exist on the machine):"
  sort -u /tmp/system-libs.txt
} > /out/BUILD-INFO.txt