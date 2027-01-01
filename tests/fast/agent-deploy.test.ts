import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import fs, {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { operatorRefusal } from '@crawlfoundry/contracts/operator-refusal'
import { connectionKey } from '@crawlfoundry/core'
import { agentKey } from '@crawlfoundry/core/provider-settings'
import { makeKey, seal, unlock } from '../../deploy/archive.ts'
import { sameServices, serviceFileMatches } from '../../deploy/check-update.ts'
import type * as Config from '../../deploy/config.ts'
import type * as Control from '../../deploy/control.ts'
import { atomicFile } from '../../deploy/files.ts'
import { derivedProviderKey } from '../../deploy/mail.ts'
import { sellerDocuments, sellerTerms } from '../agent-contract.ts'
import { installerPackage, runInstaller } from './run-installer.ts'

await test('a newly installed agent role covers the SQL calls of the isolated service', () => {
  const role = readFileSync('deploy/agent-role.sql', 'utf8')
  const grants = new Set([...role.matchAll(/\b(\w+\.\w+)\(/g)].map((match) => match[1]))
  const sharedOnly = new Set([
    'app.own_agent_catalog',
    'data.backfill_briefs',
    'jobs.expire_agent_starts',
    'jobs.agent_notices',
    'jobs.review_existing_actions',
  ])
  const required = new Set([
    'pgboss.job_now',
    'app.ready',
    'app.service_mode',
    'app.provider_runtime',
    'app.settle_provider_usage',
    'jobs.agent_beat',
    'jobs.next_agent_job',
  ])
  for (const [file, calls] of [
    ['agent-worker', /\b((?:jobs|data|app)\.\w+)(?=\(|`)/g],
    ['agent-models', /\b(jobs\.(?:agent_\w+|save_agent_models|keep_run_price))\(/g],
    ['company', /\b(data\.(?:run_\w+|propose_company))\(/g],
    ['computers', /\b(jobs\.computer_\w+)\(/g],
    ['repository-read', /\b(jobs\.\w+)\(/g],
  ] as const) {
    const source = readFileSync('packages/database/src/' + file + '.ts', 'utf8')
    const names = [...source.matchAll(calls)].map((match) => match[1]!)
    assert.ok(names.length, file)
    for (const name of names) if (!sharedOnly.has(name)) required.add(name)
  }
  assert.deepEqual(
    [...required].filter((name) => !grants.has(name)),
    [],
  )
  assert.deepEqual(
    [...sharedOnly].filter((name) => grants.has(name)),
    [],
  )
  assert.ok(role.includes('jobs.end_agent_start(uuid,text,text,bigint)'))
  assert.ok(role.includes('jobs.note_agent_reason(uuid,uuid,bigint,text,bigint,text)'))
})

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

const packageInstaller = installerPackage('cf', 'config', 'control')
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
  mkdirSync(join(home, 'web/assets'), { recursive: true })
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
    import { appendFileSync, existsSync, readFileSync } from 'node:fs'
    import { join } from 'node:path'
    export function spawn() { throw new Error('Unexpected spawn') }
    let paused = false
    export function spawnSync(command, args, options) {
      if (command !== 'docker') throw new Error('Unexpected command')
      const call = args.join(' ')
      const trace = join(import.meta.dirname, 'commands')
      appendFileSync(trace, call+'\\n')
      const ok = (stdout = '') => ({ status: 0, stdout })
      if (args.includes('template1')) return {status:0, stdout:'ready'}
      if (args.includes('psql')) {
        if (options.input.includes('pg_database_size')) return ok('4096')
        if (options.input.includes('pg_try_advisory_lock')) {
          appendFileSync(trace, 'schema-lock\\n')
          return ok('t')
        }
        const role = options.input.split('\\n').find(s => s.startsWith('CREATE ROLE cf_agent'))
        if (role) appendFileSync(trace, role+'\\n')
      }
      if (args[0] === 'context') return ok('unix:///mock')
      if (args[0] === 'container' && args[1] === 'ls' && args.some((a) => a.startsWith('label=com.docker.compose.project='))) return ok()
      if (args[0] === 'container' && args[1] === 'inspect' && args.at(-1).endsWith('-operator')) return { status: 1 }
      if (args[0] === 'version') return ok('linux/amd64')
      if (args[0] === 'run') {
        const { action } = JSON.parse(options.input)
        if (['drain', 'restart', 'migrate'].includes(action))
          appendFileSync(trace, 'operator.'+action+'\\n')
        const probe = join(import.meta.dirname, 'probe')
        if (action === 'status' && JSON.parse(options.input).recovery && existsSync(probe)) {
          appendFileSync(trace, options.input+'\\n')
          return ok(readFileSync(probe, 'utf8'))
        }
        const failure = join(import.meta.dirname, 'failure')
        if (action === 'continue-connect-book' && existsSync(failure))
          return JSON.parse(readFileSync(failure, 'utf8'))
        if (action === 'approve-agent-seller') return ok(JSON.stringify({ status: 'approved' }))
        if (action === 'revoke-agent-seller') return ok(JSON.stringify({ revoked: true }))
        if (action === 'check-statement') {
          appendFileSync(trace, options.input+'\\n')
          return ok(JSON.stringify({ known:true,wallet:true,openHolds:0,debtCents:0,entries:[] }))
        }
        if (['record-payment','approve-cloud-funding','credit-cloud-payment','credit-connect-payment','revoke-cloud-funding','continue-connect-book'].includes(action)) {
          appendFileSync(trace, options.input+'\\n')
          if (action === 'credit-connect-payment' && JSON.parse(options.input).entry.bookedAtMs === 2)
            return ok(JSON.stringify({ status:'reconciliation_required' }))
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
      if (call.endsWith('df -Pk /var/lib/postgresql')) return ok('/dev/db 8388608 1024 8387584 1% /')
      if (call.endsWith('running postgres')) return ok('postgres')
      if (call.endsWith('ps -a --format json'))
        return ok(JSON.stringify(['app','postgres','browser','worker','mail','valkey']
          .map(Service => ({ Service, State: 'running' }))))
      if (call.endsWith('running worker')) return ok('worker')
      if (process.env.FAIL_AGENT && call.endsWith('--force-recreate agent')) return { status: 1 }
      return ok()
    }
  `,
  )
  packageInstaller(root, { 'node:child_process': mock })
  async function invoke(args: string[], input?: string, status = 0, fail = false) {
    writeFileSync(trace, '')
    const result = await runInstaller(cli, [...args, '--home', home], {
      env: { ...process.env, FAIL_AGENT: fail ? '1' : '', CF_AGENT_KEY_MODE: 'shared' },
      input,
    })
    assert.equal(result.status, status, result.stderr)
    return { trace: readFileSync(trace, 'utf8'), stdout: result.stdout, stderr: result.stderr }
  }
  async function run(args: string[], status = 0, fail = false) {
    return (await invoke(args, undefined, status, fail)).trace
  }
  async function bootstrap() {
    const config = (await import(pathToFileURL(join(root, 'config.mjs')).href)) as typeof Config
    const control = (await import(pathToFileURL(join(root, 'control.mjs')).href)) as typeof Control
    writeFileSync(trace, '')
    control.firstDatabase(config.open(home))
    return readFileSync(trace, 'utf8')
  }
  return {
    root,
    home,
    cli,
    file,
    instance,
    templates,
    previous,
    secrets,
    signing,
    run,
    invoke,
    bootstrap,
  }
}

await test('check-recovery reads one source status and never treats missing evidence as clear', async (t) => {
  const { root, file, instance, previous, invoke, run } = controller(t)
  const cmd = ['check-recovery']
  const state = {
    installed: true,
    paused: false,
    schema: 1,
    recovery: 'ok',
    pending: 1,
    reserved: '0',
    connect: { pending: 0 },
    private: 'sensitive',
  }
  const probe = async (patch: object, status: number) => {
    writeFileSync(join(root, 'probe'), JSON.stringify({ ...state, ...patch }))
    const result = await invoke(cmd, undefined, status)
    assert.equal(result.stderr, '')
    assert.doesNotMatch(result.stdout, /private|sensitive|owner@demo/u)
    const calls = result.trace.split('\n').filter((s) => s.startsWith('{'))
    assert.deepEqual(
      calls.map((s): unknown => JSON.parse(s)),
      [{ action: 'status', recovery: true }],
    )
    return JSON.parse(result.stdout) as Record<string, unknown>
  }
  assert.equal((await probe({}, 0)).status, 'clear')
  const agent = await probe({ recovery: 'agent' }, 2)
  assert.equal(agent.status, 'blocked')
  assert.equal(agent.reason, 'agent')
  assert.match(String(agent.next), /agent-receipts/u)
  const sale = await probe({ recovery: 'connect', connect: { pending: 1 } }, 2)
  assert.equal(sale.reason, 'connect')
  assert.match(String(sale.next), /check-invoice --grant/u)
  assert.match(String(sale.next), /reconcile-connect/u)
  const active = await probe({ recovery: 'connect_sent', connect: { pending: 1 } }, 2)
  assert.equal(active.status, 'blocked')
  assert.equal(active.reason, 'connect_sent')
  assert.match(String(active.next), /Wait for Connect sales/u)
  assert.doesNotMatch(String(active.next), /reconcile-connect/u)
  for (const patch of [
    { recovery: undefined },
    { recovery: 'sensitive' },
    { connect: undefined },
    { connect: { pending: 1 } },
    { reserved: '1' },
    { schema: 2 },
    { paused: true },
  ])
    assert.equal((await probe(patch, 2)).status, 'unknown')
  writeFileSync(join(root, 'probe'), 'sensitive')
  const unreadable = await invoke(cmd, undefined, 2)
  assert.match(unreadable.stdout, /"status":"unknown"/u)
  assert.doesNotMatch(unreadable.stdout + unreadable.stderr, /sensitive/u)
  assert.equal(await run([...cmd, '--confirm'], 1), '')
  writeFileSync(file, JSON.stringify({ ...instance, version: previous }))
  const stale = await invoke(cmd, undefined, 2)
  assert.match(stale.stdout, /"status":"unknown"/u)
  assert.doesNotMatch(stale.trace, /src\/operator/u)
})

await test('repository inspection refuses launch flags and never provisions an older provider key', async (t) => {
  const { root, home, cli, secrets, run } = controller(t)
  const check = ['repository-check']
  // The one start as a program of its own. All other commands run in this process, where
  // nobody would notice that the program does not end.
  const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8', timeout: 30000 })
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /repository-check --home DIR/)
  for (const flag of ['--confirm', '--offline', '--disable', '--automatic'])
    assert.equal(await run([...check, flag], 1), '')
  for (const args of [
    ['repository-start'],
    ['repository-start', '--confirm', '--offline'],
    ['repository-stop', '--confirm'],
    ['repository-stop', '--disable'],
  ])
    assert.equal(await run(args, 1), '')
  assert.doesNotMatch(await run(check, 1), /compose|version|run|pull|exec/)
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

await test('free collection respects older environments and stays out of market and Connect profiles', async (t) => {
  const { root, home } = controller(t)
  const { open, environment } = (await import(
    pathToFileURL(join(root, 'config.mjs')).href
  )) as typeof Config
  const base = open(home)
  const providers = { id: randomUUID(), external: false, suggestions: true, google: false }
  const enabled = { ...base, providers, version: '0.0.4' }
  for (const version of ['0.0.1', '0.0.2', '0.0.3'])
    assert.doesNotMatch(environment({ ...enabled, version }), /CF_FREE_RESEARCH/)
  for (const version of ['0.0.4', '0.0.10', '1.0.9'])
    assert.match(environment({ ...enabled, version }), /^CF_FREE_RESEARCH=1$/m)
  assert.doesNotMatch(
    environment({ ...enabled, providers: { ...providers, external: true } }),
    /CF_FREE_RESEARCH/,
  )
  assert.doesNotMatch(environment({ ...enabled, disconnected: 'local' }), /CF_FREE_RESEARCH/)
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
    const calls = await run(args, 1)
    assert.doesNotMatch(calls, /compose --project| pull | build | run | exec | up | stop /)
  }
  assert.equal(control.automaticUpdateReady(config.open(home)), false)
  assert.equal(readFileSync(journal, 'utf8'), '{}')
})

await test('full shutdown remains available while restored or retired apps cannot resume', async (t) => {
  const { home, run } = controller(t)
  await run(['agent-isolate', '--confirm'])
  for (const marker of ['restored.json', 'retired']) {
    writeFileSync(join(home, marker), '{}')
    assert.doesNotMatch(await run(['agent-stop'], 1), /compose --project| up | stop /)
    const calls = await run(['stop'])
    assert.match(calls, /--profile agent stop --timeout 45 agent/)
    assert.doesNotMatch(calls, / up | run | start /)
  }
})

await test('the packaged CLI confirms the three seller documents and keeps the response private', async (t) => {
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
  assert.doesNotMatch((await invoke(approve, input, 1)).trace, /src\/operator/u)
  const accepted = await invoke([...approve, '--confirm'], input)
  assert.equal(accepted.stdout.trim(), '{"status":"approved"}')
  assert.equal(accepted.stderr, '')
  const refused = await invoke([...approve, '--confirm'], '{"login":"sensitive"}', 1)
  assert.doesNotMatch(refused.trace, /src\/operator/u)
  assert.doesNotMatch(refused.stdout + refused.stderr, /sensitive|owner@demo/u)
  const revoked = await invoke(['revoke-agent-seller', ...owner, '--grant', scope.id, '--confirm'])
  assert.equal(revoked.stdout.trim(), '{"revoked":true}')
  assert.equal(revoked.stderr, '')
})

await test('the installed CLI reads a statement without confirmation and requires it for a posting', async (t) => {
  const { root, home, instance, run, invoke } = controller(t)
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
  assert.match(await run(['check-statement', ...args]), /"action":"check-statement"/u)
  assert.doesNotMatch(await run(['check-statement', ...args, '--confirm'], 1), /src\/operator/u)
  const payment = {
    kind: 'payment',
    grossCents: 1190,
    bookedAtMs: 1,
    feeCents: 12,
    reference: 'private-payment-ref',
  }
  writeFileSync(path, JSON.stringify({ ...period, entries: [payment] }))
  assert.doesNotMatch(await run(['check-statement', ...args], 2), /private-payment-ref/u)
  const original = {
    ...scope,
    ...payment,
    netCents: 1000,
    taxCents: 190,
    taxVersion: 'v1',
    basis: 'payment',
    id,
    paymentId: id,
    linked: null,
  }
  writeFileSync(path, JSON.stringify(original))
  assert.doesNotMatch(await run(['record-payment', ...args], 1), /src\/operator/u)
  const posted = await run(['record-payment', ...args, '--confirm'])
  assert.match(posted, /"action":"record-payment"/u)
  assert.doesNotMatch(posted, /private-payment-ref/u)
  const grant = randomUUID()
  assert.doesNotMatch(await run(['credit-cloud-payment', ...args, '--confirm'], 1), /src\/operator/u)
  assert.doesNotMatch(
    await run(['credit-cloud-payment', ...args, '--grant', grant], 1),
    /src\/operator/u,
  )
  const credited = await run(['credit-cloud-payment', ...args, '--grant', grant, '--confirm'])
  assert.match(credited, /"action":"credit-cloud-payment"/u)
  assert.doesNotMatch(credited, /private-payment-ref/u)
  const credit = ['credit-connect-payment', ...args]
  const confirm = [...credit, '--grant', grant, '--confirm']
  assert.doesNotMatch(await run(confirm, 1), /src\/operator/u)
  const connect = { ...original, channel: 'connect' }
  writeFileSync(path, JSON.stringify(connect))
  assert.doesNotMatch(await run(['record-payment', ...args, '--confirm'], 1), /src\/operator/u)
  assert.doesNotMatch(await run(confirm, 1), /src\/operator/u)
  const paired = { ...connect, agreement: randomUUID() }
  writeFileSync(path, JSON.stringify(paired))
  assert.doesNotMatch(await run([...credit, '--confirm'], 1), /src\/operator/u)
  assert.doesNotMatch(await run([...credit, '--grant', grant], 1), /src\/operator/u)
  const funding = await run(confirm)
  assert.match(funding, /"action":"credit-connect-payment"/u)
  assert.doesNotMatch(funding, /private-payment-ref/u)
  writeFileSync(path, JSON.stringify({ ...paired, bookedAtMs: 2 }))
  assert.match((await invoke(confirm, undefined, 2)).stdout, /reconciliation_required/u)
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
  assert.doesNotMatch(await run([...continuation, '--confirm'], 1), /src\/operator/u)
  assert.doesNotMatch(await run([...continuation, '--grant', grant], 1), /src\/operator/u)
  const continued = await run([...continuation, '--grant', grant, '--confirm'])
  assert.match(continued, /"action":"continue-connect-book"/u)
  assert.doesNotMatch(continued, /private-payment-ref|e{64}/u)
  const refused = async (stderr: string, match: RegExp, status = 1, stdout = '') => {
    writeFileSync(join(root, 'failure'), JSON.stringify({ status, stdout, stderr }))
    const result = await invoke([...continuation, '--grant', grant, '--confirm'], undefined, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, match)
    assert.doesNotMatch(result.stderr, /private|owner@demo|cf-operator|[a-f0-9]{8}-|a{64}/u)
  }
  await refused(operatorRefusal.pairing, /account and agreement.*pairing/u)
  await refused(operatorRefusal.statement, /complete statement/u)
  await refused(operatorRefusal.recovery, /recovery/u)
  await refused(operatorRefusal.review, /Reconcile/u)
  await refused(operatorRefusal.unknown, /Local operation refused/u)
  const docker = /Docker run failed/u
  await refused('private engine text', docker)
  await refused(operatorRefusal.pairing + 'private details', docker)
  await refused(operatorRefusal.pairing, docker, 125)
  await refused(operatorRefusal.pairing, docker, 1, 'private response')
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
  assert.doesNotMatch(await run(['approve-cloud-funding', ...args], 1), /src\/operator/u)
  assert.match(
    await run(['approve-cloud-funding', ...args, '--confirm']),
    /"action":"approve-cloud-funding"/u,
  )
  const revoke = ['revoke-cloud-funding', ...args.slice(0, -2), '--grant', grant]
  assert.doesNotMatch(await run(revoke, 1), /src\/operator/u)
  assert.match(await run([...revoke, '--confirm']), /"action":"revoke-cloud-funding"/u)
})

await test('isolated key mode persists without starting the agent, even on failure or update rollback', async (t) => {
  const { root, home, file, instance, templates, previous, secrets, signing, run, bootstrap } =
    controller(t)
  const start = ['agent-start', '--confirm']
  assert.doesNotMatch(await bootstrap(), /cf_agent/)
  assert.doesNotMatch(await run(['start']), /agent/)
  assert.equal(await run(['agent-isolate'], 1), '')
  assert.doesNotMatch(await run(start, 1), / up /)
  await run(['agent-isolate', '--confirm'])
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
  assert.ok(yaml.includes('CF_AGENT_SLOTS: ${CF_AGENT_SLOTS:-2}'))
  assert.ok(yaml.includes('CF_COMPUTER_PACKAGE: ${CF_COMPUTER_PACKAGE:-}'))
  assert.ok(yaml.includes('CF_COMPUTER_SUBSCRIPTION: ${CF_COMPUTER_SUBSCRIPTION:-1}'))
  const beforeComputer = yaml.replace(/^ +CF_COMPUTER_.*\r?\n/gm, '')
  assert.ok(serviceFileMatches('agent.yaml', beforeComputer, yaml))
  const previousAgent = beforeComputer.replace(/^ +CF_AGENT_SLOTS:.*\r?\n/m, '')
  assert.ok(serviceFileMatches('agent.yaml', previousAgent, yaml))
  assert.equal(
    serviceFileMatches('agent.yaml', previousAgent.replace('isolated', 'shared'), yaml),
    false,
  )
  assert.match(yaml, /secrets: \[agent, agent-key\]/)
  assert.match(yaml, / {2}app:\s+volumes: \[agent-catalog:\/run\/cf-catalog\]/)
  assert.match(
    yaml,
    / {2}agent:\s+profiles: \[agent\][\s\S]*?volumes: \[agent-catalog:\/run\/cf-catalog:ro\]/,
  )
  assert.deepEqual(
    yaml.split(/\r?\n/).filter((line) => line.includes('volumes:')),
    [
      '    volumes: [agent-catalog:/run/cf-catalog]',
      '    volumes: [agent-catalog:/run/cf-catalog:ro]',
      'volumes:',
    ],
  )
  assert.match(yaml, /\nvolumes:\s+agent-catalog:\s*\nnetworks:/)
  assert.doesNotMatch(yaml, /signing|providers-key|ports:|privileged:|\bworker\b/)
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
  const ordinary = await run(['start'])
  assert.match(ordinary, /-f agent.yaml up /)
  assert.doesNotMatch(ordinary, /--profile/)
  assert.equal(await run(['agent-start'], 1), '')
  assert.doesNotMatch(await run(start, 1), / up /)
  const password = join(secrets, 'agent')
  copyFileSync(join(secrets, 'worker'), password)
  assert.doesNotMatch(await run(start, 1), / up /)
  writeFileSync(password, randomBytes(32).toString('hex'))
  const agentKeyFile = join(secrets, 'agent-key')
  rmSync(agentKeyFile)
  writeFileSync(agentKeyFile, derivedProviderKey(signing, instance.epoch))
  assert.doesNotMatch(await run(start, 1), / up /)
  writeFileSync(agentKeyFile, key)
  writeFileSync(overlay, yaml.replaceAll('isolated', 'shared'))
  assert.doesNotMatch(await run(start, 1), / up /)
  assert.equal(sameServices({ ...isolated, home }, templates), false)
  writeFileSync(overlay, yaml)
  assert.match(await run(start, 1, true), /--profile agent stop --timeout 45 agent/)
  checkMode()
  assert.match(await run(start), /--profile agent up .*--no-deps --force-recreate agent/)
  for (const action of ['agent-stop', 'stop']) {
    assert.match(await run([action]), /--profile agent stop --timeout 45 agent/)
    checkMode()
  }
  const before = { ...isolated, version: previous }
  writeFileSync(file, JSON.stringify(before))
  const archive = join(home, 'backup')
  const update = join(home, 'update.json')
  const resume = ['update', '--archive', archive]
  const state = { before, after: isolated, phase: 'prepare', path: archive, at: Date.now() }
  writeFileSync(update, JSON.stringify({ ...state, after: instance }))
  assert.doesNotMatch(await run(resume, 1), / up /)
  writeFileSync(update, JSON.stringify(state))
  assert.doesNotMatch(await run(resume, 1), /--profile agent stop/)
  await makeKey(join(root, 'recovery', instance.id + '.key'))
  const rollback = await run(resume, 1)
  assert.match(
    rollback,
    /--profile agent stop --timeout 45 agent\n[\s\S]*operator\.drain\n[\s\S]*schema-lock\n[\s\S]*operator\.restart\n/,
  )
  assert.doesNotMatch(rollback, /operator\.migrate/)
  assert.match(rollback, /-f agent.yaml up -d --wait --wait-timeout 420\n/)
  assert.doesNotMatch(rollback, /--profile agent up/)
  assert.equal(existsSync(update), false)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), before)
  writeFileSync(file, JSON.stringify(isolated))
  writeFileSync(update, JSON.stringify({ ...state, phase: 'start' }))
  const finish = await run(resume)
  assert.match(finish, /-f agent.yaml up -d --wait --wait-timeout 420\n/)
  assert.doesNotMatch(finish, /--profile agent up|operator\.migrate/)
  assert.equal(existsSync(update), false)
  checkMode()
  for (const invalid of ['0', '9', '1.5', '2x'])
    assert.equal(await run([...start, '--slots', invalid], 1), '')
  assert.equal(await run(['agent-stop', '--slots', '1'], 1), '')
  assert.equal(await run(['agent-start', '--slots', '1'], 1), '')
  checkMode()
  for (const slots of [1, 8]) {
    assert.match(await run([...start, '--slots', String(slots)]), /--profile agent up /)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...isolated, agentSlots: slots })
    assert.ok(readFileSync(join(home, '.env'), 'utf8').includes('CF_AGENT_SLOTS=' + slots + '\n'))
    await run(['agent-stop'])
  }
  assert.match(await run(start), /--profile agent up /)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...isolated, agentSlots: 8 })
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

await test('atomic replacement preserves the requested read-only mode', (t) => {
  const path = join(temporary(t), 'profile')
  atomicFile(path, 'old', 0o444)
  atomicFile(path, 'new', 0o444)
  assert.equal(readFileSync(path, 'utf8'), 'new')
  assert.equal(statSync(path).mode & 0o222, 0)
  atomicFile(path, 'writable')
  assert.ok(statSync(path).mode & 0o200)
})

await test('a failed replacement retains the original contents and read-only mode', (t) => {
  const folder = temporary(t)
  const path = join(folder, 'profile')
  atomicFile(path, 'old', 0o444)
  const rename = t.mock.method(fs, 'renameSync', () => {
    if (process.platform === 'win32') assert.ok(statSync(path).mode & 0o200)
    throw new Error('Replacement failed')
  })
  try {
    syncBuiltinESMExports()
    assert.throws(() => atomicFile(path, 'changed'), /Replacement failed/)
  } finally {
    rename.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(readFileSync(path, 'utf8'), 'old')
  assert.equal(statSync(path).mode & 0o222, 0)
  assert.deepEqual(fs.readdirSync(folder), ['profile'])
})

await test('failure to launch backups is a warning and a missing second disk still starts local backups', async (t) => {
  const { root, home, secrets, invoke } = controller(t)
  const release = join(root, 'images/release.json')
  writeFileSync(release, readFileSync(release, 'utf8').replace('one.sql', 'automatic_backups.sql'))
  const missing = await invoke(['start'])
  assert.match(missing.stderr, /Automatic backups unavailable/)
  writeFileSync(join(secrets, 'backup-key'), randomBytes(32).toString('hex'))
  writeFileSync(
    join(home, 'backups.json'),
    JSON.stringify({ disabled: false, directory: join(root, 'absent') }),
  )
  const fallback = await invoke(['start'])
  assert.match(fallback.stderr, /Second location unavailable/)
  assert.match(fallback.trace, /--profile backup up -d --no-deps --force-recreate backup/)
  assert.doesNotMatch(fallback.trace, /backup-copy.yaml/)
  const absent = await invoke(['status'], undefined, 2)
  assert.match(absent.trace, /--profile backup ps -a/)
  assert.match(absent.stdout, /"backup": "absent"/)
  writeFileSync(join(home, 'backups.json'), JSON.stringify({ disabled: true }))
  const disabled = await invoke(['status'])
  assert.match(disabled.stdout, /"backup": "disabled"/)
})
