import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'
import { connectionKey } from '@crawlfoundry/core'
import { agentKey } from '@crawlfoundry/core/provider-settings'
import { makeKey, seal, unlock } from '../../deploy/archive.ts'
import { sameServices } from '../../deploy/check-update.ts'
import type * as Config from '../../deploy/config.ts'
import type * as Control from '../../deploy/control.ts'
import { derivedProviderKey } from '../../deploy/mail.ts'
import { sellerDocuments, sellerTerms } from '../agent-contract.ts'

function temporary(t: TestContext) {
  const stage = resolve('.agent-work/staging')
  mkdirSync(stage, { recursive: true })
  const parent = realpathSync(stage)
  const root = mkdtempSync(join(parent, 'agent-deploy-'))
  t.after(() => {
    assert.equal(dirname(realpathSync(root)), parent)
    rmSync(root, { recursive: true, maxRetries: 3 })
  })
  return root
}

// Bundle the real CLI with the process boundary replaced. No Docker daemon or network.
function controller(t: TestContext) {
  const root = temporary(t)
  const home = join(root, 'home')
  const secrets = join(home, 'secrets')
  const templates = join(root, 'templates')
  const trace = join(root, 'commands')
  const mock = join(root, 'docker.mjs')
  const cli = join(root, 'cf.mjs')
  const hash = 'a'.repeat(64)
  const version = '1.0.1'
  const previous = '1.0.0'
  const mode = 'nginx'
  const epoch = randomUUID()
  mkdirSync(secrets, { recursive: true, mode: 0o700 })
  mkdirSync(join(root, 'images'))
  cpSync('deploy/templates', templates, { recursive: true })
  for (const name of ['compose.yaml', 'nginx.yaml', 'preview.yaml'])
    copyFileSync(join(templates, name), join(home, name))
  const signing = randomBytes(32).toString('hex')
  writeFileSync(join(secrets, 'signing'), signing)
  for (const name of ['app', 'worker', 'auth', 'postgres', 'migrate'])
    writeFileSync(join(secrets, name), randomBytes(32).toString('hex'))
  const images = Object.fromEntries(
    ['app', 'worker', 'browser', 'postgres', 'valkey'].map((name) => [
      'CF_' + name.toUpperCase() + '_IMAGE',
      'crawlfoundry.local/' + name + ':' + hash.slice(0, 20),
    ]),
  )
  const instance = {
    id: 'cf0000000000000000',
    epoch,
    mode,
    version,
    images,
    origin: 'https://test.example',
    port: 3120,
  } as const
  const file = join(home, 'instance.json')
  writeFileSync(file, JSON.stringify(instance))
  writeFileSync(
    join(home, '.env'),
    Object.entries({
      ...images,
      CF_ORIGIN: instance.origin,
      CF_EPOCH: epoch,
      CF_BIND: '0.0.0.0',
      CF_PORT: 443,
      CF_UPSTREAM: instance.port,
    })
      .map(([k, v]) => k + '=' + v + '\n')
      .join(''),
  )
  writeFileSync(
    join(root, 'images/release.json'),
    JSON.stringify({
      version,
      schema: 1,
      postgres: 18,
      queueSchema: 49,
      platform: 'linux/amd64',
      keyVersion: 1,
      migrations: [{ name: 'one.sql', digest: hash }],
      minimumFreeMiB: 2048,
      web: hash,
      images: { app: hash, browser: hash, worker: hash },
      predecessors: [{ version: previous, schema: 1, fixture: true, webCompatible: true }],
    }),
  )
  writeFileSync(
    mock,
    `
    import { appendFileSync } from 'node:fs'
    import { join } from 'node:path'
    export function spawn() { throw new Error('Unexpected spawn') }
    let paused = false
    export function spawnSync(command, args, options) {
      if (command !== 'docker') throw new Error('Unexpected command')
      const call = args.join(' ')
      const trace = join(import.meta.dirname, 'commands')
      appendFileSync(trace, call+'\\n')
      if (args.includes('psql')) {
        const role = options.input.split('\\n').find(s => s.startsWith('CREATE ROLE cf_agent'))
        if (role) appendFileSync(trace, role+'\\n')
      }
      const ok = (stdout = '') => ({ status: 0, stdout })
      if (args[0] === 'context') return ok('unix:///mock')
      if (args[0] === 'container' && args[1] === 'ls' && args.some((a) => a.startsWith('label=com.docker.compose.project='))) return ok()
      if (args[0] === 'container' && args[1] === 'inspect' && args.at(-1).endsWith('-operator')) return { status: 1 }
      if (args[0] === 'version') return ok('linux/amd64')
      if (args[0] === 'run') {
        const { action } = JSON.parse(options.input)
        if (action === 'approve-agent-seller') return ok(JSON.stringify({ status: 'approved' }))
        if (action === 'revoke-agent-seller') return ok(JSON.stringify({ revoked: true }))
        if (action === 'check-statement') {
          appendFileSync(trace, options.input+'\\n')
          return ok(JSON.stringify({ known:true,wallet:true,openHolds:0,debtCents:0,entries:[] }))
        }
        if (['record-payment','approve-cloud-funding','credit-cloud-payment','revoke-cloud-funding','continue-connect-book'].includes(action)) {
          appendFileSync(trace, options.input+'\\n')
          return ok(JSON.stringify({ status:'recorded' }))
        }
        if (action === 'drain') {
          paused = true
          return { status: 1 }
        }
        return ok(JSON.stringify({
          paused, installed: true, worker: true, browser: true, schema: 1,
          backupAt: Date.now(), verifiedAt: Date.now(),
        }))
      }
      if (args[0] !== 'compose') throw new Error('Unexpected Docker operation')
      if (call.endsWith('ps -a --format json'))
        return ok(JSON.stringify(['app','postgres','browser','worker','mail','valkey']
          .map(Service => ({ Service, State: 'running' }))))
      if (call.endsWith('running worker')) return ok('worker')
      if (process.env.FAIL_AGENT && call.endsWith('--force-recreate agent')) return { status: 1 }
      return ok()
    }
  `,
  )
  buildSync({
    entryPoints: ['deploy/cf.ts', 'deploy/control.ts', 'deploy/config.ts'],
    platform: 'node',
    bundle: true,
    target: 'node24',
    format: 'esm',
    outdir: root,
    outExtension: { '.js': '.mjs' },
    alias: { 'node:child_process': mock },
  })
  function invoke(args: string[], input?: string, status = 0, fail = false) {
    writeFileSync(trace, '')
    const result = spawnSync(process.execPath, [cli, ...args, '--home', home], {
      env: { ...process.env, FAIL_AGENT: fail ? '1' : '', CF_AGENT_KEY_MODE: 'shared' },
      encoding: 'utf8',
      input,
    })
    assert.equal(result.status, status, result.stderr)
    return { trace: readFileSync(trace, 'utf8'), stdout: result.stdout, stderr: result.stderr }
  }
  function run(args: string[], status = 0, fail = false) {
    return invoke(args, undefined, status, fail).trace
  }
  async function bootstrap() {
    const config = (await import(pathToFileURL(join(root, 'config.mjs')).href)) as typeof Config
    const control = (await import(pathToFileURL(join(root, 'control.mjs')).href)) as typeof Control
    writeFileSync(trace, '')
    control.firstDatabase(config.open(home))
    return readFileSync(trace, 'utf8')
  }
  return { root, home, file, instance, templates, previous, secrets, signing, run, invoke, bootstrap }
}

await test('repository inspection refuses launch flags and never provisions an older provider key', async (t) => {
  const { root, home, secrets, run, invoke } = controller(t)
  const check = ['repository-check']
  assert.match(invoke(['--help']).stdout, /repository-check --home DIR/)
  for (const flag of ['--confirm', '--offline', '--disable', '--automatic'])
    assert.equal(run([...check, flag], 1), '')
  for (const args of [
    ['repository-start'],
    ['repository-start', '--confirm', '--offline'],
    ['repository-stop', '--confirm'],
    ['repository-stop', '--disable'],
  ])
    assert.equal(run(args, 1), '')
  assert.doesNotMatch(run(check, 1), /compose|version|run|pull|exec/)
  const config = (await import(pathToFileURL(join(root, 'config.mjs')).href)) as typeof Config
  const installation = {
    ...config.open(home),
    providers: { id: randomUUID(), external: true, suggestions: false, google: false },
  }
  const file = join(secrets, 'providers-key')
  assert.throws(() => config.checkProviderFiles(installation, 'inspect'), /missing provider key/)
  assert.equal(existsSync(file), false)
  config.checkProviderFiles(installation, true)
  assert.equal(existsSync(file), true)
})

await test('an unresolved repository session prevents reconfiguration and updates before a side effect', async (t) => {
  const { root, home, run } = controller(t)
  const config = (await import(pathToFileURL(join(root, 'config.mjs')).href)) as typeof Config
  const control = (await import(pathToFileURL(join(root, 'control.mjs')).href)) as typeof Control
  const journal = join(home, 'repository-session.json')
  writeFileSync(journal, '{}', { mode: 0o600 })
  for (const args of [
    ['start'],
    ['agent-isolate', '--confirm'],
    ['agent-start', '--confirm'],
    ['providers', '--disable'],
    ['renderer', '--disable'],
    ['tracking', '--disable'],
    ['update', '--archive', join(root, 'unused.archive')],
    ['apply-channel', '--source', root, '--sequence', '1', '--confirm'],
  ]) {
    const calls = run(args, 1)
    assert.doesNotMatch(calls, /compose --project| pull | build | run | exec | up | stop /)
  }
  assert.equal(control.automaticUpdateReady(config.open(home)), false)
  assert.equal(readFileSync(journal, 'utf8'), '{}')
})

await test('full shutdown remains available while restored or retired apps cannot resume', (t) => {
  const { home, run } = controller(t)
  run(['agent-isolate', '--confirm'])
  for (const marker of ['restored.json', 'retired']) {
    writeFileSync(join(home, marker), '{}')
    assert.doesNotMatch(run(['agent-stop'], 1), /compose --project| up | stop /)
    const calls = run(['stop'])
    assert.match(calls, /--profile agent stop --timeout 45 agent/)
    assert.doesNotMatch(calls, / up | run | start /)
  }
})

await test('the packaged CLI confirms the three seller documents and keeps the response private', (t) => {
  const { instance, invoke } = controller(t)
  const scope = sellerTerms(instance.epoch, randomUUID(), randomUUID(), randomUUID())
  using files = sellerDocuments(scope)
  const owner = [
    '--email',
    'owner@demo.example',
    '--organization',
    scope.organization,
    '--workspace',
    scope.workspace,
  ]
  const approve = [
    'approve-agent-seller',
    ...owner,
    ...files.receipt.flatMap((file) => ['--receipt', file]),
  ]
  const input = JSON.stringify(scope)
  assert.doesNotMatch(invoke(approve, input, 1).trace, /src\/operator/u)
  const accepted = invoke([...approve, '--confirm'], input)
  assert.equal(accepted.stdout.trim(), '{"status":"approved"}')
  assert.equal(accepted.stderr, '')
  const refused = invoke([...approve, '--confirm'], '{"login":"sensitive"}', 1)
  assert.doesNotMatch(refused.trace, /src\/operator/u)
  assert.doesNotMatch(refused.stdout + refused.stderr, /sensitive|owner@demo/u)
  const revoked = invoke(['revoke-agent-seller', ...owner, '--grant', scope.id, '--confirm'])
  assert.equal(revoked.stdout.trim(), '{"revoked":true}')
  assert.equal(revoked.stderr, '')
})

await test('the installed CLI reads a statement without confirmation and requires it for a posting', (t) => {
  const { home, instance, run } = controller(t)
  const path = join(home, 'private.json')
  const organization = randomUUID(),
    workspace = randomUUID(),
    id = randomUUID()
  const args = [
    '--email',
    'owner@demo.example',
    '--organization',
    organization,
    '--workspace',
    workspace,
    '--receipt',
    path,
  ]
  const scope = {
    channel: 'cloud',
    mode: 'live',
    currency: 'EUR',
    organization,
    workspace,
    accountHash: 'a'.repeat(64),
    epoch: instance.epoch,
  }
  const period = { ...scope, fromMs: 1, untilMs: 2, openingCents: 0, closingCents: 0, entries: [] }
  writeFileSync(path, JSON.stringify(period))
  assert.match(run(['check-statement', ...args]), /"action":"check-statement"/u)
  assert.doesNotMatch(run(['check-statement', ...args, '--confirm'], 1), /src\/operator/u)
  const payment = {
    kind: 'payment',
    grossCents: 1190,
    bookedAtMs: 1,
    feeCents: 12,
    reference: 'private-payment-ref',
  }
  writeFileSync(path, JSON.stringify({ ...period, entries: [payment] }))
  assert.doesNotMatch(run(['check-statement', ...args], 2), /private-payment-ref/u)
  writeFileSync(
    path,
    JSON.stringify({
      ...scope,
      ...payment,
      netCents: 1000,
      taxCents: 190,
      taxVersion: 'v1',
      basis: 'payment',
      id,
      paymentId: id,
      linked: null,
    }),
  )
  assert.doesNotMatch(run(['record-payment', ...args], 1), /src\/operator/u)
  const posted = run(['record-payment', ...args, '--confirm'])
  assert.match(posted, /"action":"record-payment"/u)
  assert.doesNotMatch(posted, /private-payment-ref/u)
  const grant = randomUUID()
  assert.doesNotMatch(run(['credit-cloud-payment', ...args, '--confirm'], 1), /src\/operator/u)
  assert.doesNotMatch(run(['credit-cloud-payment', ...args, '--grant', grant], 1), /src\/operator/u)
  const credited = run(['credit-cloud-payment', ...args, '--grant', grant, '--confirm'])
  assert.match(credited, /"action":"credit-cloud-payment"/u)
  assert.doesNotMatch(credited, /private-payment-ref/u)
  writeFileSync(
    path,
    JSON.stringify({
      ...period,
      channel: 'connect',
      sourceEpoch: randomUUID(),
      agreement: randomUUID(),
      closingCents: 1178,
      entries: [
        {
          ...payment,
          id,
          paymentId: id,
          netCents: 1000,
          taxCents: 190,
          taxVersion: 'v1',
          evidenceHash: 'e'.repeat(64),
        },
      ],
    }),
  )
  const continuation = ['continue-connect-book', ...args]
  assert.doesNotMatch(run([...continuation, '--confirm'], 1), /src\/operator/u)
  assert.doesNotMatch(run([...continuation, '--grant', grant], 1), /src\/operator/u)
  const continued = run([...continuation, '--grant', grant, '--confirm'])
  assert.match(continued, /"action":"continue-connect-book"/u)
  assert.doesNotMatch(continued, /private-payment-ref|e{64}/u)
  writeFileSync(
    path,
    JSON.stringify({
      ...scope,
      id: grant,
      accountId: randomUUID(),
      priceVersion: 2,
      taxVersion: 'v1',
      agreementHash: 'b'.repeat(64),
      legalHash: 'c'.repeat(64),
      taxHash: 'd'.repeat(64),
      expiresAtMs: Date.now() + 3600000,
    }),
  )
  assert.doesNotMatch(run(['approve-cloud-funding', ...args], 1), /src\/operator/u)
  assert.match(run(['approve-cloud-funding', ...args, '--confirm']), /"action":"approve-cloud-funding"/u)
  const revoke = ['revoke-cloud-funding', ...args.slice(0, -2), '--grant', grant]
  assert.doesNotMatch(run(revoke, 1), /src\/operator/u)
  assert.match(run([...revoke, '--confirm']), /"action":"revoke-cloud-funding"/u)
})

await test('isolated key mode persists without starting the agent, even on failure or update rollback', async (t) => {
  const { home, file, instance, templates, previous, secrets, signing, run, bootstrap } = controller(t)
  const start = ['agent-start', '--confirm']
  assert.doesNotMatch(await bootstrap(), /cf_agent/)
  assert.doesNotMatch(run(['start']), /agent/)
  assert.equal(run(['agent-isolate'], 1), '')
  assert.doesNotMatch(run(start, 1), / up /)
  run(['agent-isolate', '--confirm'])
  const role = (await bootstrap()).split('\n').find((s) => s.startsWith('CREATE ROLE cf_agent'))
  assert.ok(role && role.includes(' NOLOGIN ') && !role.includes('PASSWORD'))
  assert.ok(readFileSync('deploy/agent-role.sql', 'utf8').includes(role))
  const isolated = { ...instance, agentKeyMode: 'isolated' as const }
  const checkMode = () => assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), isolated)
  checkMode()
  const overlay = join(home, 'agent.yaml')
  const yaml = readFileSync(overlay, 'utf8')
  assert.equal(yaml.match(/CF_AGENT_KEY_MODE: isolated/g)?.length, 2)
  assert.match(yaml, /profiles: \[agent\]/)
  assert.match(yaml, /restart: 'no'/)
  assert.match(yaml, /CF_TASK: agent/)
  assert.match(yaml, /secrets: \[agent, agent-key\]/)
  assert.doesNotMatch(yaml, /signing|providers-key|ports:|volumes:|privileged:|\bworker\b/)
  const key = readFileSync(join(secrets, 'agent-key'), 'utf8').trim()
  const mode = process.env.CF_AGENT_KEY_MODE
  try {
    process.env.CF_AGENT_KEY_MODE = 'isolated'
    assert.equal(key, agentKey(connectionKey(signing, instance.epoch)).toString('hex'))
    assert.notEqual(key, derivedProviderKey(signing, instance.epoch))
  } finally {
    if (mode === undefined) delete process.env.CF_AGENT_KEY_MODE
    else process.env.CF_AGENT_KEY_MODE = mode
  }
  const ordinary = run(['start'])
  assert.match(ordinary, /-f agent.yaml up /)
  assert.doesNotMatch(ordinary, /--profile/)
  assert.equal(run(['agent-start'], 1), '')
  assert.doesNotMatch(run(start, 1), / up /)
  const password = join(secrets, 'agent')
  copyFileSync(join(secrets, 'worker'), password)
  assert.doesNotMatch(run(start, 1), / up /)
  writeFileSync(password, randomBytes(32).toString('hex'))
  const agentKeyFile = join(secrets, 'agent-key')
  rmSync(agentKeyFile)
  writeFileSync(agentKeyFile, derivedProviderKey(signing, instance.epoch))
  assert.doesNotMatch(run(start, 1), / up /)
  writeFileSync(agentKeyFile, key)
  writeFileSync(overlay, yaml.replaceAll('isolated', 'shared'))
  assert.doesNotMatch(run(start, 1), / up /)
  assert.equal(sameServices({ ...isolated, home }, templates), false)
  writeFileSync(overlay, yaml)
  assert.match(run(start, 1, true), /--profile agent stop --timeout 45 agent/)
  checkMode()
  assert.match(run(start), /--profile agent up .*--no-deps --force-recreate agent/)
  for (const action of ['agent-stop', 'stop']) {
    assert.match(run([action]), /--profile agent stop --timeout 45 agent/)
    checkMode()
  }
  const before = { ...isolated, version: previous }
  writeFileSync(file, JSON.stringify(before))
  const archive = join(home, 'backup')
  const update = join(home, 'update.json')
  const resume = ['update', '--archive', archive]
  const state = { before, after: isolated, phase: 'prepare', path: archive, at: Date.now() }
  writeFileSync(update, JSON.stringify({ ...state, after: instance }))
  assert.doesNotMatch(run(resume, 1), / up /)
  writeFileSync(update, JSON.stringify(state))
  const rollback = run(resume, 1)
  assert.match(rollback, /--profile agent stop --timeout 45 agent/)
  assert.match(rollback, /-f agent.yaml up -d --wait --wait-timeout 420\n/)
  assert.doesNotMatch(rollback, /--profile agent up/)
  assert.equal(existsSync(update), false)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), before)
  writeFileSync(file, JSON.stringify(isolated))
  writeFileSync(update, JSON.stringify({ ...state, phase: 'start' }))
  const finish = run(resume)
  assert.match(finish, /-f agent.yaml up -d --wait --wait-timeout 420\n/)
  assert.doesNotMatch(finish, /--profile agent up/)
  assert.equal(existsSync(update), false)
  checkMode()
})

await test('backups preserve isolated mode and accept older manifests without a mode', async (t) => {
  const root = temporary(t)
  const key = join(root, 'key')
  const assets = join(root, 'assets')
  mkdirSync(assets)
  await makeKey(key)
  for (const agentKeyMode of [undefined, 'isolated'] as const) {
    const path = join(root, 'archives', agentKeyMode ?? 'legacy')
    const metadata = {
      agentKeyMode,
      source: 'cf0000000000000000',
      schema: 1,
      version: '1.0.0',
      at: Date.now(),
    }
    await seal(path, key, assets, metadata, Readable.from([Buffer.from('PGDMP')]), Promise.resolve())
    await using backup = await unlock(path, key, root)
    assert.equal(backup.info.agentKeyMode, agentKeyMode)
  }
})
