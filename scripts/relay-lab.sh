#!/usr/bin/env bash
# Relay lab: tests the room relay on one Linux machine, with no real network involved.
#
# Builds a small fake internet with network namespaces:
#   - a private DHT (bootstrap + a few nodes) on 10.99.0.1
#   - the host on 10.99.0.2, with a public address (it is elected as the relay)
#   - guests A and B, each behind its own NAT router with randomized ports (like strict
#     mobile or company NATs): they cannot hole punch each other, so A <-> B must go
#     through the relay, while A <-> host and B <-> host connect directly.
# Then runs a room with the three members and checks that everyone hears everyone.
#
# Needs root (namespaces, iptables), iproute2 and node. Usage:
#   sudo scripts/relay-lab.sh            the test: A and B must connect through the relay
#   sudo scripts/relay-lab.sh --control  the same without relay: A and B must NOT connect
# Everything is removed at the end (namespaces wp-*).
set -euo pipefail
cd "$(dirname "$0")/.."

say () { printf '\033[1m==> %s\033[0m\n' "$*"; }
die () { printf '\033[31m✖ %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "needs root: sudo $0 $*"

# node: sudo resets PATH, so a node installed with nvm, fnm, volta or in ~/.local is not found.
# Look in the invoking user's shell too, or take NODE=/path/to/node from the command line.
NODE="${NODE:-$(command -v node || true)}"
if [ -z "$NODE" ] && [ -n "${SUDO_USER:-}" ]; then
  NODE="$(sudo -u "$SUDO_USER" -i bash -c 'command -v node' 2>/dev/null || true)"
fi
[ -n "$NODE" ] && [ -x "$NODE" ] || die "node not found (sudo hides your PATH). Run: sudo NODE=\"\$(command -v node)\" $0"
command -v ip >/dev/null || die "ip not found: sudo dnf install iproute"
command -v iptables >/dev/null || die "iptables not found: sudo dnf install iptables-nft"
[ -d node_modules/hyperdht ] && [ -d node_modules/blind-relay ] || die "dependencies missing: run npm install first (as your user)"
say "node: $NODE ($("$NODE" --version))"

DIR="$(mktemp -d)"
NS="wp-inet wp-boot wp-host wp-natA wp-a wp-natB wp-b"

cleanup () {
  for p in $(jobs -p); do kill "$p" 2>/dev/null || true; done
  for n in $NS; do ip netns del "$n" 2>/dev/null || true; done
  if [ -d "${DIR:-}" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
    rm -rf /tmp/relay-lab-last && cp -r "$DIR" /tmp/relay-lab-last && chmod -R a+rX /tmp/relay-lab-last
  fi
  rm -rf "$DIR"
}
trap cleanup EXIT
cleanup 2>/dev/null || true
DIR="$(mktemp -d)"

say "building the fake network (namespaces wp-*)"
for n in $NS; do ip netns add "$n"; ip -n "$n" link set lo up; done

# The "internet": a bridge in wp-inet
ip -n wp-inet link add br0 type bridge
ip -n wp-inet link set br0 up

# plug <namespace> <interface> <address/24> : connects a namespace to the internet bridge
plug () {
  ip link add "$2" netns "$1" type veth peer name "p-$1" netns wp-inet
  ip -n wp-inet link set "p-$1" master br0 up
  ip -n "$1" addr add "$3" dev "$2"
  ip -n "$1" link set "$2" up
}
plug wp-boot eth0 10.99.0.1/24
plug wp-host eth0 10.99.0.2/24
plug wp-natA wan 10.99.0.10/24
plug wp-natB wan 10.99.0.11/24

# lan <router> <client> <prefix> : a home network behind a NAT router with randomized ports
lan () {
  ip link add lan netns "$1" type veth peer name eth0 netns "$2"
  ip -n "$1" addr add "$3.1/24" dev lan
  ip -n "$1" link set lan up
  ip -n "$2" addr add "$3.2/24" dev eth0
  ip -n "$2" link set eth0 up
  ip -n "$2" route add default via "$3.1"
  ip netns exec "$1" sysctl -qw net.ipv4.ip_forward=1
  ip netns exec "$1" iptables -t nat -A POSTROUTING -o wan -j MASQUERADE --random-fully
}
lan wp-natA wp-a 192.168.10
lan wp-natB wp-b 192.168.20
command -v ping >/dev/null && ! ip netns exec wp-a ping -c1 -W2 10.99.0.1 >/dev/null && die "network check failed: wp-a cannot reach 10.99.0.1 through its NAT"

export WATCHPARTY_DHT_BOOTSTRAP=10.99.0.1:49737
CONTROL=0
if [ "${1:-}" = "--control" ]; then CONTROL=1; fi
CODE="$DIR/code"
if [ "${1:-}" = "--control" ]; then say "control run: guests do NOT use the relay"; fi
say "starting the private DHT, the host, then guests A and B (up to 90 s, logs kept in /tmp/relay-lab-last)"
ip netns exec wp-boot "$NODE" scripts/relay-lab-node.mjs boot 10.99.0.1 > "$DIR/boot.log" 2>&1 &
sleep 3
ip netns exec wp-host "$NODE" scripts/relay-lab-node.mjs host Host "$CODE" > "$DIR/host.log" 2>&1 &
PH=$!
sleep 4
NORELAY=""; if [ $CONTROL -eq 1 ]; then NORELAY=1; fi
ip netns exec wp-a env LAB_NO_RELAY=$NORELAY "$NODE" scripts/relay-lab-node.mjs guest A "$CODE" > "$DIR/a.log" 2>&1 &
PA=$!
ip netns exec wp-b env LAB_NO_RELAY=$NORELAY "$NODE" scripts/relay-lab-node.mjs guest B "$CODE" > "$DIR/b.log" 2>&1 &
PB=$!

# Live progress: print the members' result lines as they come
tail -q -n +1 -F "$DIR/host.log" "$DIR/a.log" "$DIR/b.log" 2>/dev/null | grep --line-buffered -E '^\[(Host|A|B)\]' &

ok=0
wait $PA || ok=1
wait $PB || ok=1
kill $PH 2>/dev/null || true
wait $PH 2>/dev/null || true
sleep 1
say "details"
for f in boot host a b; do echo "----- $f"; grep -E '^\[(boot|Host|A|B)\]|relay|DHT ready|HOLEPUNCH|connection' "$DIR/$f.log" | tail -n 12 || true; done
echo
# Through the relay, A sees B at the host's address (10.99.0.2), not at B's NAT (10.99.0.11)
relayed=0; grep -q 'B@10.99.0.2' "$DIR/a.log" && relayed=1
if [ $CONTROL -eq 1 ]; then
  if [ $ok -ne 0 ]; then echo "✔ control: without the relay, A and B could not connect (as expected)"; exit 0; fi
  echo "✖ control: A and B connected without the relay, so this lab does not reproduce strict NATs"; exit 1
fi
if [ $ok -eq 0 ] && [ $relayed -eq 1 ]; then echo "✔ relay lab: A and B heard each other, through the relay"; exit 0; fi
if [ $ok -eq 0 ]; then echo "? relay lab: A and B connected, but not through the relay"; exit 1; fi
echo "✖ relay lab: A and B did not connect"; exit 1
