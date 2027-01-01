import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Socket } from 'node:net'
import { configuration, prepare } from '../../apps/worker/src/sandboxd/firecracker.ts'
import { frame, Request, Response } from '../../apps/worker/src/sandboxd/protocol.ts'
import { checkLabProfile } from '../../deploy/sandbox/profile.ts'
import { checkSandboxContainer } from '../../packages/core/src/sandboxd.ts'

const snapshot = {
  linux: true,
  kvm: true,
  status: [
    'Uid: 1001 1001 1001 1001',
    'NoNewPrivs: 1',
    'Seccomp: 2',
    ...['Inh', 'Prm', 'Eff', 'Bnd', 'Amb'].map((name) => 'Cap' + name + ': 0000000000000000'),
  ].join('\n'),
  devices: 'Inter-| Receive | Transmit\n face |bytes packets\n lo:' + ' 0'.repeat(16),
  cpu: '200000 100000',
  memory: '1610612736',
  pids: '64',
}

await test('only an isolated Linux entrypoint can boot the fixed diskless and offline guest', async () => {
  if (process.platform !== 'linux' || process.pid !== 1)
    await assert.rejects(prepare(new AbortController().signal), /Sandbox host unavailable/)
  const config = Object.fromEntries<unknown>(configuration('/tmp/unit.sock'))
  assert.deepEqual(Object.keys(config), ['/machine-config', '/boot-source', '/vsock', '/actions'])
  assert.deepEqual(config['/machine-config'], { vcpu_count: 2, mem_size_mib: 1024, smt: false })
  assert.deepEqual(config['/vsock'], { guest_cid: 3, uds_path: '/tmp/unit.sock' })
  assert.deepEqual(config['/actions'], { action_type: 'InstanceStart' })
  assert.doesNotMatch(JSON.stringify(config), /network|eth0|mm[dD]s|drive|token|key|secret|password/i)
})

await test('the sandbox contract excludes caller flags, credentials and oversized output', () => {
  const identity = { v: 1, runId: randomUUID(), generation: 1 }
  const job = { ...identity, program: 'print(5)' }
  assert.equal(Request.safeParse(job).success, true)
  for (const extra of [
    { generation: 0 },
    { program: '\0' },
    { program: 'ä'.repeat(8193) },
    { args: [] },
    { env: {} },
    { path: '/tmp/vm' },
  ])
    assert.equal(Request.safeParse({ ...job, ...extra }).success, false)
  for (const result of [
    { status: 'ok', output: 'a'.repeat(8193) },
    { status: 'failed', output: 'secret' },
    { status: 'bad' },
  ])
    assert.equal(Response.safeParse({ ...identity, result }).success, false)
})

await test('sandbox frames reject incomplete, oversized, malformed and multiple replies', async () => {
  const socket = new Socket()
  const abort = new AbortController()
  const read = () => frame(socket, abort.signal, 10)
  const valid = read()
  socket.emit('data', Buffer.from('O'))
  socket.emit('data', Buffer.from('K\n'))
  assert.equal(await valid, 'OK')
  for (const data of [Buffer.from('a\nb\n'), Buffer.from('x'.repeat(11)), Buffer.from([0xff, 10])]) {
    const value = read()
    socket.emit('data', data)
    await assert.rejects(value)
  }
  const incomplete = read()
  socket.emit('end')
  await assert.rejects(incomplete)
  const revoked = read()
  abort.abort()
  await assert.rejects(revoked)
  socket.destroy()
})

await test('even a matching Firecracker profile cannot authorize execution', () => {
  assert.equal(checkSandboxContainer(snapshot), 'execution-disabled')
  for (const change of [{ linux: false }, { kvm: false }])
    assert.equal(checkSandboxContainer({ ...snapshot, ...change }), 'kvm')
  assert.equal(checkSandboxContainer({ ...snapshot, kvm: false, devices: '' }), 'network')
  assert.equal(checkSandboxContainer({ ...snapshot, kvm: false, pids: 'max' }), 'limits')
})

await test('only an isolated self-host agent gets its own database role and optional private sockets', () => {
  const environment = {
    CF_EPOCH: randomUUID(),
    CF_DB_HOST: 'postgres',
    CF_TASK: 'agent',
    CF_SERVICE_MODE: 'selfhost',
    CF_AGENT_KEY_MODE: 'isolated',
    CF_AGENT_SANDBOX: 'firecracker',
  }
  const mount = {
    type: 'bind',
    source: '/run/cf-sandboxd/control',
    target: '/run/cf-sandboxd',
    read_only: true,
  }
  const source = { ...mount, source: '/run/cf-repository', target: '/run/cf-repository' }
  const catalog = { type: 'volume', source: 'agent-catalog', target: '/run/cf-catalog', read_only: true }
  const agent = {
    environment,
    networks: { 'agent-outbound': null, state: null },
    secrets: ['agent', 'agent-key'].map((source) => ({ source, target: '/run/secrets/' + source })),
    volumes: [mount, catalog],
  }
  const githubMount = { type: 'bind', source: '/run/cf-github', target: '/run/cf-github' }
  const github = {
    user: '10001:10001',
    command: ['src/github.mjs'],
    read_only: true,
    cap_drop: ['ALL'],
    security_opt: ['no-new-privileges:true'],
    environment: {
      CF_GITHUB_APP: '1',
      CF_GITHUB_READ_ONLY: '1',
      CF_ORIGIN: 'https://app.example',
      CF_EPOCH: environment.CF_EPOCH,
    },
    secrets: [{ source: 'github-app', target: '/run/secrets/github-app' }],
    networks: { 'github-egress': null },
    volumes: [githubMount],
  }
  const app = {
    environment: { CF_GITHUB_APP: '1', CF_REPOSITORY_SOCKET: '1' },
    group_add: ['10001'],
    networks: { frontend: null, state: null },
    secrets: [{ source: 'app', target: '/run/secrets/app' }],
    volumes: [{ ...githubMount, read_only: true }],
  }
  const check = (
    change: object,
    repository = false,
    profiles: object = repository ? { github, app } : {},
  ) =>
    checkLabProfile(
      JSON.stringify({ services: { agent: { ...agent, ...change }, ...profiles } }),
      repository,
    )
  check({})
  for (const address of ['', 'oci://registry.example/team/computer-package@sha256:' + 'a'.repeat(64)])
    for (const flag of ['0', '1'])
      check({
        environment: { ...environment, CF_COMPUTER_PACKAGE: address, CF_COMPUTER_SUBSCRIPTION: flag },
      })
  assert.throws(() => check({ volumes: [mount, { ...catalog, read_only: false }] }))
  const withFiles = {
    environment: { ...environment, CF_REPOSITORY_SOCKET: '1' },
    volumes: [mount, source, catalog],
  }
  check(withFiles, true)
  assert.throws(() => check(withFiles, true, { app }))
  for (const change of [
    { networks: { state: null } },
    { user: '1000:1000' },
    { privileged: true },
    { volumes: [githubMount, mount] },
    { secrets: [...github.secrets, ...app.secrets] },
    { environment: { ...github.environment, CF_GITHUB_READ_ONLY: undefined } },
  ])
    assert.throws(() => check(withFiles, true, { app, github: { ...github, ...change } }))
  for (const change of [
    { networks: github.networks },
    { secrets: github.secrets },
    { volumes: [githubMount] },
    { group_add: [] },
  ])
    assert.throws(() => check(withFiles, true, { github, app: { ...app, ...change } }))
  assert.throws(() => check(withFiles))
  assert.throws(() => check({}, true))
  for (const change of [
    { CF_TASK: 'audits' },
    { CF_COMPUTER_PACKAGE: 'oci://registry.example/team/computer-package:latest' },
    { CF_COMPUTER_SUBSCRIPTION: 'maybe' },
    { CF_SERVICE_MODE: 'connect-cloud' },
    { CF_SERVICE_MODE: 'connect-local' },
    { CF_AGENT_KEY_MODE: 'shared' },
    { CF_GITHUB_APP: '1' },
    { CF_AGENT_SANDBOX: undefined },
  ])
    assert.throws(() => check({ environment: { ...environment, ...change } }))
  for (const leaked of ['github-app', 'worker', 'signing', 'providers-key']) {
    assert.throws(() =>
      check({ secrets: [...agent.secrets, { source: leaked, target: '/run/secrets/' + leaked }] }),
    )
    assert.throws(() =>
      check({ secrets: [{ source: leaked, target: '/run/secrets/agent' }, agent.secrets[1]] }),
    )
  }
  assert.throws(() => check({ networks: { ...agent.networks, 'github-egress': null } }))
  for (const change of [{ read_only: false }, { source: '/var/run/docker.sock' }])
    assert.throws(() => check({ volumes: [{ ...mount, ...change }, catalog] }))
})

await test('reject root, missing or duplicate controls and retained capabilities', () => {
  for (const status of [
    '',
    snapshot.status.replace('1001', '0'),
    snapshot.status + '\nSeccomp: 2',
    snapshot.status.replace('Privs: 1', 'Privs: 0'),
    snapshot.status.replace('Seccomp: 2', 'Seccomp: 0'),
    ...['Inh', 'Prm', 'Eff', 'Bnd', 'Amb'].map((key) =>
      snapshot.status.replace(key + ': 0', key + ': 1'),
    ),
  ])
    assert.equal(checkSandboxContainer({ ...snapshot, status }), 'privileges')
})

await test('reject even unaddressed interfaces and incomplete device evidence', () => {
  for (const devices of [
    '',
    snapshot.devices + '\neth0:' + ' 0'.repeat(16),
    snapshot.devices.replace('lo:', 'tap0:'),
  ])
    assert.equal(checkSandboxContainer({ ...snapshot, devices }), 'network')
})

await test('require bounded cgroup v2 quotas with room above the guest', () => {
  for (const change of [
    { cpu: 'max 100000' },
    { cpu: '200001 100000' },
    { cpu: '1 0' },
    { cpu: '1 1 extra' },
    { memory: '1073741824' },
    { memory: '1610612737' },
    { memory: 'max' },
    { pids: '65' },
    { pids: 'max' },
    { pids: '0' },
  ])
    assert.equal(checkSandboxContainer({ ...snapshot, ...change }), 'limits')
})
