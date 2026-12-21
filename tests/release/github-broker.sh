#!/bin/sh
# Run against a local app image built from an extracted update (0700/0600).
# No host mounts, network, KVM, real credentials or database are needed.
set -eu
case "${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}" in
  unix://*|npipe://*) ;;
  *) exit 1 ;;
esac
image=$(docker image inspect --format '{{.Id}}' "${1:?Expected a local app image}")
export CF_ORIGIN=https://app.example
CF_EPOCH=$(node -p 'crypto.randomUUID()')
export CF_EPOCH
name=cfbrokerr-$CF_EPOCH
volume="type=volume,source=$name"
socket="$volume,volume-subpath=broker,target=/run/cf-github"
run() {
  docker run --pull never --network none --read-only --init --cap-drop ALL \
    --security-opt no-new-privileges --pids-limit 32 --memory 256m \
    -e CF_EPOCH -e CF_ORIGIN -e CF_GITHUB_APP=1 "$@"
}
cleanup() {
  docker rm -f "$name-app" "$name" "$name-seed" >/dev/null 2>&1 || true
  docker volume rm "$name" >/dev/null
}
docker volume create "$name" >/dev/null
trap cleanup EXIT
run --rm -i --name "$name-seed" --user 10001:10001 --mount "$volume,target=/tmp" \
  "$image" --input-type=module - <<'JS'
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
mkdirSync('/tmp/broker', { mode: 0o750 })
mkdirSync('/tmp/secret', { mode: 0o700 })
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})
const connection = {
  organizationId: randomUUID(), workspaceId: randomUUID(), installationId: 23, repositoryId: 45,
  owner: 'demo', repo: 'site', root: 'web', baseBranch: 'main', access: 'read',
}
writeFileSync('/tmp/secret/github-app', JSON.stringify({
  origin: process.env.CF_ORIGIN, epoch: process.env.CF_EPOCH, appId: 78, botId: 79,
  clientId: 'demo', clientSecret: randomBytes(32).toString('hex'), privateKey,
  repositories: [{ connection }],
}), { mode: 0o400, flag: 'wx' })
JS
run -d --name "$name" --user 10001:10001 -e CF_GITHUB_READ_ONLY=1 --mount "$socket" \
  --mount "$volume,volume-subpath=secret,target=/run/secrets,readonly" "$image" src/github.mjs >/dev/null
run --rm -i --name "$name-app" --user 1000:1000 --group-add 10001 --mount "$socket,readonly" \
  "$image" --input-type=module - <<'JS'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { setTimeout } from 'node:timers/promises'
const endpoint = '/run/cf-github/broker.sock'
assert.throws(() => lstatSync('/run/secrets/github-app'), { code: 'ENOENT' })
assert.throws(() => writeFileSync('/run/cf-github/probe', ''), { code: 'EROFS' })
for (let i = 0; i < 100 && !existsSync(endpoint); i++) await setTimeout(100)
const socket = lstatSync(endpoint)
assert.ok(socket.isSocket() && socket.uid === 10001 && socket.gid === 10001)
assert.equal(socket.mode & 0o7777, 0o660)
async function hello(epoch) {
  const client = createConnection(endpoint)
  client.setTimeout(3000, () => client.destroy(new Error('Broker timeout')))
  const command = { op: 'hello', epoch, origin: process.env.CF_ORIGIN }
  client.write(JSON.stringify({ profile: null, command }) + '\n')
  let response = ''
  for await (const chunk of client) response += chunk
  return JSON.parse(response)
}
const { result } = await hello(process.env.CF_EPOCH)
assert.deepEqual(Object.keys(result).sort(), ['appId', 'clientId', 'epoch', 'origin', 'repositories'])
assert.equal(result.repositories[0].connection.access, 'read')
assert.ok((await hello(randomUUID())).error === 'forbidden')
JS
docker stop "$name" >/dev/null
test "$(docker inspect --format '{{.State.ExitCode}}' "$name")" = 0
echo 'PASS offline broker entry point, app socket and epoch isolation'
