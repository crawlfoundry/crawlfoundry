#!/bin/sh
# Only an empty offline lab with the reviewed unit, controller and probe bundle.
set -eu
test "$CF_SANDBOX_SYSTEMD_LAB" = 1
test "$(id -u)" = 0
test "$(cat /proc/1/comm)" = systemd
test -c /dev/kvm
test -f probe.mjs
for iface in /sys/class/net/*; do test "$iface" = /sys/class/net/lo; done
unset DOCKER_CONTEXT DOCKER_HOST SYSTEMD_HOST SYSTEMD_BUS_ADDRESS
export DOCKER_HOST=unix:///var/run/docker.sock
test -S /var/run/docker.sock
unit=cf-sandboxd.service
test "$(systemctl show -p ActiveState --value "$unit")" = inactive
test ! -S /run/cf-sandboxd/control/worker.sock
empty() {
  containers=$(docker ps -aq)
  test -z "$containers"
}
empty
image=$(node -p 'require("/opt/cf-sandbox/manifest.json").image')
peer() {
  docker run --name cfvmr-sandbox-probe --rm --pull never --network none --read-only --user 1000:1000 \
    --cap-drop ALL --security-opt no-new-privileges --cgroupns=private --ipc=none \
    --memory 256m --memory-swap 256m --cpus 1 --pids-limit 32 -e CF_SANDBOX_LAB=1 \
    -v /run/cf-sandboxd/control:/run/cf-sandboxd:ro -i --entrypoint /usr/local/bin/node \
    "$image" --input-type=module - "$@" < probe.mjs
}
ready() {
  test "$(systemctl is-active "$unit")" = active
  test -S /run/cf-sandboxd/control/worker.sock
  test "$(stat -c '%u:%g %a' /run/cf-sandboxd/control/worker.sock)" = '0:1000 660'
}
# Wait for the labelled driver and its Firecracker child, not just a socket.
running() {
  driver=$(docker inspect -f '{{.State.Pid}}' "$name" 2>/dev/null) || return 1
  test "$driver" -gt 0 || return 1
  for child in $(cat "/proc/$driver/task/$driver/children"); do
    if test "$(cat "/proc/$child/comm")" = firecracker; then return 0; fi
  done
  return 1
}
trap 'systemctl stop "$unit"' EXIT
systemctl start "$unit"
ready
for action in driver stop restart crash; do
  run=$(node -p 'require("node:crypto").randomUUID()')
  name=cf-offline-$run
  marker=/var/lib/cf-sandboxd/$run
  test ! -e "$marker"
  peer interrupt "$run" &
  client=$!
  n=0
  until running; do n=$((n+1)); test "$n" -lt 80; sleep .1; done
  id=$(docker inspect -f '{{.Id}}' "$name")
  label=$(docker inspect -f '{{index .Config.Labels "org.crawlfoundry.offline-v1"}}' "$id")
  test "$(cat "$marker")" = "$label"
  case "$action" in
    driver) docker kill "$id" >/dev/null ;;
    stop) systemctl stop "$unit" ;;
    restart) systemctl restart "$unit" ;;
    crash) systemctl kill --kill-who=main --signal=KILL "$unit" ;;
  esac
  wait "$client"
  if test "$action" = crash; then
    n=0
    until test "$(systemctl show -p ActiveState --value "$unit")" = failed; do
      n=$((n+1)); test "$n" -lt 80; sleep .1
    done
    test "$(systemctl show -p Result --value "$unit")" = signal
  fi
  empty
  test ! -d "/run/cf-sandboxd/$name"
  test "$(cat "$marker")" = "$label"
  if test "$action" = stop || test "$action" = crash; then
    test ! -S /run/cf-sandboxd/control/worker.sock
    systemctl start "$unit"
  fi
  ready
  peer interrupt "$run"
  peer calculation
  empty
  echo "PASS $action, interrupted run refused, fresh run completed"
done
systemctl stop "$unit"
trap - EXIT
test ! -S /run/cf-sandboxd/control/worker.sock
empty
