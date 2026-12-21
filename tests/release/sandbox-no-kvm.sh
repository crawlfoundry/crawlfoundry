#!/bin/sh
# Use only in an empty, offline, disposable Linux guest. Never attach KVM.
set -eu
test "$CF_SANDBOX_NO_KVM_LAB" = 1
test "$(uname -sm)" = "Linux x86_64"
test "$(id -u)" = 0
test ! -e /dev/kvm
test ! -e /opt/cf-sandbox
test ! -e /run/cf-sandboxd
test ! -e /var/lib/cf-sandboxd
for iface in /sys/class/net/*; do
  case "$iface" in /sys/class/net/lo|/sys/class/net/docker0) ;; *) exit 1 ;; esac
done
routes=$(ip route show)
if echo "$routes" | grep -q '^default '; then exit 1; fi
unset DOCKER_CONTEXT DOCKER_HOST
export DOCKER_HOST=unix:///var/run/docker.sock
test -S /var/run/docker.sock
empty() {
  containers=$(docker ps -aq)
  test -z "$containers"
}
empty
mkdir -m 700 /run/cf-sandboxd /var/lib/cf-sandboxd
rc=0
CF_SANDBOX_HOST=isolated-lab node controller.mjs serve || rc=$?
echo "Controller exit $rc"
test "$rc" = 69
test -z "$(ls -A /run/cf-sandboxd)"
empty
CF_SANDBOX_HOST=isolated-lab node controller.mjs cleanup
echo 'PASS local Docker API, controller refused KVM before publishing a socket'
mkdir -m 700 peer
chown 1000:1000 peer
run() {
  docker run --pull never --rm --network none --read-only --user 1000:1000 \
    --cap-drop ALL --security-opt no-new-privileges --pids-limit 64 --memory 1536m \
    --memory-swap 1536m --cpus 2 --cgroupns=private --ipc=none \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777 \
    -v "$PWD/main.mjs:/opt/cf-vm/main.mjs:ro" -v "$PWD/peer:/run/cf-sandboxd" \
    --entrypoint /usr/local/bin/node "$(cat image)" "$@"
}
run --input-type=module -e '
  import assert from "node:assert/strict"
  import {existsSync} from "node:fs"
  import {networkInterfaces} from "node:os"
  assert.equal(process.pid, 1)
  assert.equal(process.getuid(), 1000)
  assert(!existsSync("/dev/kvm"))
  assert(!existsSync("/var/run/docker.sock"))
  assert.deepEqual(Object.keys(networkInterfaces()).filter(n => n !== "lo"), [])
  console.log("PASS PID 1, non-root, no KVM, no Docker socket, loopback only")
'
rc=0
run /opt/cf-vm/main.mjs || rc=$?
echo "Driver exit $rc"
test "$rc" = 69
test -z "$(ls -A peer)"
echo 'PASS driver rejected missing KVM after checking privileges, network and cgroups'
chmod 0755 peer
rc=0
run /opt/cf-vm/main.mjs || rc=$?
test "$rc" = 1
test -z "$(ls -A peer)"
empty
echo 'PASS invalid socket permissions rejected before KVM, no endpoints or containers left'
