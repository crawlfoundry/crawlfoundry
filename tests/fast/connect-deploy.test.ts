import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { z } from 'zod'
import { connectSettings } from '../connect-profile.ts'
import { installerPackage, runInstaller } from './run-installer.ts'
import { signedBundle } from './signed-bundle.ts'
import {
  ProviderSet,
  prepareProviders,
  prepareAutocomplete,
  readProviders,
  providerTemplates,
  providerServices,
  removeProviderFiles,
  checkMarketFiles,
} from '../../deploy/providers.ts'
import { withoutService } from '../../deploy/optional-services.ts'
import { sameServices } from '../../deploy/check-update.ts'
import { requireConnectIdle } from '../../deploy/connect.ts'

const parse = (input: unknown) => readProviders(Readable.from([Buffer.from(JSON.stringify(input))]))
const read = (file: string) => readFileSync(file, 'utf8')
function setup(t: TestContext) {
  const paths = signedBundle(t)
  const { home } = paths
  const secrets = join(home, 'secrets')
  chmodSync(home, 0o700)
  mkdirSync(secrets, { mode: 0o700 })
  const { client, relay } = connectSettings()
  const profile = join(home, 'connect.json')
  const store = (raw: unknown) => writeFileSync(profile, JSON.stringify(raw), { mode: 0o600 })
  const connect = { id: client.id, side: 'local' as const, organizationId: client.organizationId }
  const target = { home, origin: client.origin, epoch: client.epoch }
  store(client)
  return { ...paths, secrets, store, client, relay, connect, target }
}

await test('the installer rejects mixed sources, another tenant and an unbound or stale profile before writing secrets', async (t) => {
  const { secrets, connect, client, relay, target, store } = setup(t)
  for (const other of [
    { external: true },
    { marketSupplier: true },
    { google: {} },
    { account: relay.account },
  ]) {
    await assert.rejects(parse({ connect, ...other }), /Invalid provider configuration/)
  }
  for (const patch of [{ id: randomUUID() }, { side: 'cloud' }, { organizationId: randomUUID() }]) {
    const input = await parse({ connect: { ...connect, ...patch } })
    assert.throws(() => prepareProviders(target, input), /private Connect file/)
  }
  const input = await parse({ connect })
  for (const patch of [
    { epoch: randomUUID() },
    { origin: relay.origin },
    { account: relay.account },
    { privateKey: 'bad' },
    { agreement: { ...client.agreement, validUntil: Date.now() - 1 } },
  ]) {
    store({ ...client, ...patch })
    assert.throws(() => prepareProviders(target, input), /private Connect file/)
  }
  assert.deepEqual(readdirSync(secrets), [])
})

await test('autocomplete and its failure preserve the bound local profile, including across restart', async (t) => {
  const { secrets, client, target, connect, store } = setup(t)
  const providers = prepareProviders(target, await parse({ connect }))
  const local = { ...target, providers }
  assert.deepEqual(providerTemplates(providers), ['connect-local.yaml'])
  assert.deepEqual(providerServices(providers), ['market'])
  assert.equal(ProviderSet.safeParse({ ...providers, external: true }).success, false)
  assert.equal(ProviderSet.safeParse({ ...providers, marketSupplier: true }).success, false)
  assert.throws(() => checkMarketFiles({ ...local, epoch: randomUUID() }))
  store({ ...client, privateKey: 'tampered' })
  const next = prepareAutocomplete(local, true)
  assert.ok(next)
  assert.deepEqual(next.connect, providers.connect)
  const fallback = withoutService({ providers: next }, 'suggestions')
  assert.deepEqual(providerTemplates(fallback.providers), ['connect-local.yaml'])
  assert.deepEqual(fallback.providers?.connect, providers.connect)
  const stopped = prepareAutocomplete({ ...target, providers: next }, false)
  assert.ok(stopped)
  assert.deepEqual(stopped.connect, providers.connect)
  const staged = join(secrets, 'connect-' + stopped.id)
  assert.deepEqual(JSON.parse(read(staged)), client)
  checkMarketFiles({ ...target, providers: stopped })
  chmodSync(staged, 0o600)
  writeFileSync(staged, JSON.stringify({ ...client, payer: randomUUID() }))
  assert.throws(() => checkMarketFiles({ ...target, providers: stopped }), /private Connect file/)
  for (const set of [providers, next, stopped]) removeProviderFiles(target.home, set)
  assert.deepEqual(readdirSync(secrets), [])
})

await test('only the relay app receives the Cloud supplier credential', async (t) => {
  const { target, relay, store, secrets } = setup(t)
  const connect = { side: relay.side, organizationId: relay.payer, id: relay.id }
  const input = await parse({ connect })
  const cloud = { ...target, epoch: relay.epoch, origin: relay.origin }
  store({ ...relay, approvedLoginHash: relay.cloudLoginHash })
  assert.throws(() => prepareProviders(cloud, input))
  store(relay)
  const providers = prepareProviders(cloud, input)
  assert.deepEqual(providerTemplates(providers), ['connect-cloud.yaml'])
  assert.deepEqual(providerServices(providers), [])
  const journal = JSON.stringify(providers)
  for (const value of [relay.privateKey, relay.account.login, relay.account.password])
    assert.ok(!journal.includes(value))
  assert.deepEqual(JSON.parse(read(join(secrets, 'connect-' + providers.id))), relay)
  for (const side of ['local', 'cloud']) {
    const yaml = read('deploy/templates/connect-' + side + '.yaml')
    const count = side === 'local' ? 2 : 1
    assert.equal(yaml.split('CF_SERVICE_MODE: connect-' + side).length, count + 1)
    for (const name of ['CF_CONNECT_PROFILE', 'CF_ORIGIN', 'CF_EPOCH'])
      assert.equal(yaml.split(name + ': ${' + name + ':?}').length, count + 1)
    assert.match(yaml, /secrets: \[connect\]/)
    assert.match(yaml, /connect-\$\{CF_PROVIDER_SET:\?\}/)
    assert.doesNotMatch(yaml, /CF_MARKET_MODE|CF_MARKET_SUPPLIER|providers-key|ports:|volumes:/)
    if (side === 'local') assert.match(yaml, /CF_TASK: market[\s\S]*secrets: \[worker, connect\]/)
    else assert.doesNotMatch(yaml, /market:|worker|CF_TASK/)
  }
  const status = {
    installed: true,
    paused: false,
    connect: { approved: false, direct: false, pending: 0, simulation: false },
  }
  for (const patch of [{ paused: true }, { installed: false }, { connect: undefined }])
    assert.throws(() => requireConnectIdle({ ...status, ...patch }, undefined, providers.connect))
  for (const patch of [{ direct: true }, { pending: 1 }, { simulation: true }, { approved: true }])
    assert.throws(() =>
      requireConnectIdle(
        { ...status, connect: { ...status.connect, ...patch } },
        undefined,
        providers.connect,
      ),
    )
  requireConnectIdle(status, undefined, providers.connect)
  requireConnectIdle(
    { ...status, connect: { ...status.connect, approved: true } },
    providers.connect,
    providers.connect,
  )
  assert.throws(() =>
    requireConnectIdle({ ...status, connect: { ...status.connect, approved: true } }, providers.connect),
  )
})

const packageInstaller = installerPackage('cf')
function controller(t: TestContext) {
  const { home, bundle, secrets, connect, client, manifest } = setup(t)
  const mock = join(bundle, 'docker.mjs')
  const files = join(bundle, 'files.mjs')
  writeFileSync(
    files,
    `
    export * from 'fs'
    import { renameSync as rename } from 'fs'
    import { basename } from 'node:path'
    export function renameSync(source,target) {
      if (process.env.TEST_INTERRUPT==='before:'+basename(target)) process.exit(78)
      rename(source,target)
      if (process.env.TEST_INTERRUPT==='after:'+basename(target)) process.exit(78)
    }
    `,
  )
  const cli = join(bundle, 'cf.mjs')
  const templates = join(bundle, 'templates')
  for (const name of [
    'images.json',
    'connect-local.yaml',
    'providers.yaml',
    'market-installation.yaml',
    'suggestions.yaml',
  ])
    copyFileSync(join('deploy/templates', name), join(templates, name))
  writeFileSync(
    mock,
    `
    export function spawn(){throw new Error('Unexpected spawn')}
    if (process.env.TEST_CONNECT_NOW) Date.now=()=>Number(process.env.TEST_CONNECT_NOW)
    let stopped=false
    export function spawnSync(command,args,options){
      if(command!=='docker')throw new Error('Unexpected command')
      const ok=(stdout='')=>({status:0,stdout})
      if(args[0]==='network'){
        if(!stopped)throw new Error('Profile still active')
        const name=args.at(-1)
        if(args[1]!=='inspect'){
          process.stderr.write(args.join(' ')+'\\n')
          return process.env.TEST_NETWORK_BUSY ? {status:1} : ok()
        }
        process.stderr.write('inspect '+name+'\\n')
        const [project,key]=name.split('_')
        const id=(key==='market-outbound' ? 'b':'a').repeat(64)
        const state=process.env.TEST_NETWORK ?? [id,name,'bridge local false 0',project,key].join(' ')
        return state ? ok(state) : {status:1}
      }
      if(args[0]==='context')return ok('unix:///mock')
      if (args[0] === 'container' && args[1] === 'inspect' && args.at(-1).endsWith('-operator')) return { status: 1 }
      if(args[0]==='version')return ok('linux/amd64')
      if(args[0]==='ps' && args.includes('label=com.docker.compose.project=cf1111111111111111'))return ok()
      if(args[0]==='run' && JSON.parse(options.input).action==='bind-connect'){
        if(!stopped || JSON.parse(options.input).confirmed!==true ||
           JSON.parse(options.input).mode!=='connect-local' || !args.includes('CF_SERVICE_MODE=selfhost'))
          throw new Error('Invalid binding')
        return ok(JSON.stringify({ok:true}))
      }
      if(args[0]==='run' && JSON.parse(options.input).action==='release-connect'){
        if(!stopped || JSON.parse(options.input).confirmed!==true || !args.includes('CF_SERVICE_MODE=connect-local'))
          throw new Error('Invalid release')
        return process.env.TEST_RELEASE_FAILS ? {status:1} : ok(JSON.stringify({ok:true}))
      }
      if(args[0]==='run' && JSON.parse(options.input).action==='backup_failed')return ok('{}')
      if(args[0]==='run' && JSON.parse(options.input).action==='status')
        return ok(process.env.TEST_DATABASE_STATUS || JSON.stringify({installed:true,paused:false,connect:{
          simulation:false,direct:false,approved:false,pending:stopped && process.env.LATE_SALE?1:0}}))
      if(args[0]==='run' && JSON.parse(options.input).action==='approved'){
        if(JSON.parse(process.env.TEST_DATABASE_STATUS).paused)return {status:1}
        return ok(JSON.stringify({approved:JSON.parse(options.input).backupAt===123}))
      }
      if(args[0]!=='compose')throw new Error('Unexpected operation')
      if(args.includes('ps')&&args.includes('json')) return ok(JSON.stringify(
        ['proxy','app','postgres','browser','worker','mail','valkey','market'].map(
          Service=>({Service, State:'running', Health:'healthy'}))))
      if(args.includes('stop'))stopped=true
      return ok(args.includes('ps')?'app':'')
    }
  `,
  )
  packageInstaller(bundle, {
    'node:child_process': mock,
    'node:fs': files,
    'node:fs/promises': 'fs/promises',
  })
  const file = join(home, 'instance.json')
  const images = Object.fromEntries(
    ['app', 'worker', 'browser', 'postgres', 'valkey', 'caddy'].map((name) => [
      'CF_' + name.toUpperCase() + '_IMAGE',
      'crawlfoundry.local/' + name + ':' + 'a'.repeat(20),
    ]),
  )
  writeFileSync(
    join(home, '.env'),
    Object.entries({
      ...images,
      CF_ORIGIN: client.origin,
      CF_EPOCH: client.epoch,
      CF_BIND: '0.0.0.0',
      CF_PORT: 443,
      CF_UPSTREAM: 3120,
    })
      .map(([key, value]) => key + '=' + value + '\n')
      .join(''),
  )
  writeFileSync(
    file,
    JSON.stringify({
      id: 'cf0000000000000000',
      mode: 'caddy',
      port: 3120,
      version: manifest.version,
      images,
      origin: client.origin,
      epoch: client.epoch,
    }),
  )
  // A simulated crash ends a real program. All other commands run in this process.
  const command = async (args: string[], env: Record<string, string> = {}, input?: string) => {
    const settings = { env: { ...process.env, ...env }, input }
    return env.TEST_INTERRUPT
      ? spawnSync(process.execPath, [cli, ...args], { ...settings, encoding: 'utf8' })
      : runInstaller(cli, args, settings)
  }
  return { command, home, bundle, secrets, connect, client, manifest, templates, file }
}

function networkChanges(t: TestContext) {
  const { command, home, secrets, connect, file } = controller(t)
  writeFileSync(join(secrets, 'signing'), 'b'.repeat(64))
  async function run(args: string[], input?: object, env: Record<string, string> = {}, status = 0) {
    const result = await command([...args, '--home', home], env, JSON.stringify(input ?? {}))
    assert.equal(result.status, status, result.stderr)
    return result.stderr.trim()
  }
  return { run, connect, file, journal: join(home, 'provider-change.json') }
}

await test('only removed outbound networks are released after a committed or resumed profile change', async (t) => {
  const { run, connect, journal } = networkChanges(t)
  const inspect = (role: string) => 'inspect cf0000000000000000_' + role + '-outbound'
  const removed = (role: string, id = 'a') => inspect(role) + '\nnetwork rm ' + id.repeat(64)
  const disable = ['providers', '--disable']
  assert.equal(await run(['providers'], { external: true, autocomplete: { direct: 'google-web' } }), '')
  assert.equal(await run(['providers'], { external: true }), removed('suggestions'))
  assert.equal(await run(disable), removed('provider') + '\n' + removed('market', 'b'))
  assert.equal(await run(['providers', '--confirm'], { connect }), '')
  const blocked = await run(disable, undefined, { LATE_SALE: '1' }, 1)
  assert.match(blocked, /pending Connect sales/)
  assert.doesNotMatch(blocked, /inspect|network rm/)
  assert.equal(await run(disable, undefined, { TEST_INTERRUPT: 'after:instance.json' }, 78), '')
  assert.ok(existsSync(journal))
  assert.equal(await run(['start']), removed('connect'))
  assert.equal(existsSync(journal), false)
  assert.equal(await run(['start']), '')
})

await test('a former Connect buyer returns to a normal self-host, once and only when nothing is open', async (t) => {
  const { run, connect, file } = networkChanges(t)
  const release = ['release-connect', '--confirm']
  const mode = () =>
    z
      .object({ disconnected: z.string().optional(), providers: ProviderSet.optional() })
      .parse(JSON.parse(read(file)))
  assert.match(await run(release, undefined, {}, 1), /buying installation first/)
  await run(['providers', '--confirm'], { connect })
  assert.match(await run(release, undefined, {}, 1), /buying installation first/)
  await run(['providers', '--disable'])
  assert.equal(mode().disconnected, 'local')
  // Says what is lost before anything changes.
  assert.match(
    await run(['release-connect'], undefined, {}, 1),
    /no way back.*no longer shown.*Receipts stay.*--confirm/s,
  )
  assert.equal(mode().disconnected, 'local')
  assert.match(await run(release, undefined, { LATE_SALE: '1' }, 1), /pending Connect sales/)
  await run(release, undefined, { TEST_RELEASE_FAILS: '1' }, 1)
  assert.equal(mode().disconnected, 'local')
  // Interrupted after the database changed: the same command finishes it.
  await run(release, undefined, { TEST_INTERRUPT: 'before:.env' }, 78)
  assert.equal(mode().disconnected, 'local')
  await run(release)
  assert.equal(mode().disconnected, undefined)
  assert.equal(mode().providers?.external, true)
  assert.match(await run(release, undefined, {}, 1), /buying installation first/)
})

await test('profile cleanup skips foreign, busy or unknown networks and tolerates a lost removal race', async (t) => {
  const { run } = networkChanges(t)
  const project = 'cf0000000000000000'
  const key = 'suggestions-outbound'
  const name = project + '_' + key
  const id = 'a'.repeat(64)
  const own = [id, name, 'bridge local false 0', project, key].join(' ')
  const change = async (env: Record<string, string>) => {
    assert.equal(await run(['autocomplete', '--direct', 'google-web']), '')
    return run(['autocomplete', '--disable'], undefined, env)
  }
  for (const state of [
    '',
    own.replace(name, 'other'),
    own.replace(id, id.slice(1)),
    own.replace('false 0', 'false 1'),
    own.replace('bridge', 'overlay'),
    own.replace(' ' + project + ' ', ' other '),
    own.replace(' ' + key, ' state'),
  ])
    assert.equal(await change({ TEST_NETWORK: state }), 'inspect ' + name)
  assert.equal(await change({ TEST_NETWORK_BUSY: '1' }), 'inspect ' + name + '\nnetwork rm ' + id)
})

function interruptedChange(t: TestContext) {
  const { command, home, connect, client, file, secrets } = controller(t)
  const run = (action: string, flags: Record<string, string> = {}) =>
    command(
      [action, '--home', home, ...(action === 'providers' ? ['--confirm'] : [])],
      flags,
      JSON.stringify({ connect }),
    )
  const select = () => {
    const { id, privateKey } = connectSettings().client
    connect.id = id
    writeFileSync(join(home, 'connect.json'), JSON.stringify({ ...client, id, privateKey }))
    return privateKey
  }
  const env = join(home, '.env')
  const journal = join(home, 'provider-change.json')
  const active = () =>
    z.object({ providers: ProviderSet.optional() }).parse(JSON.parse(read(file))).providers
  return { run, select, file, secrets, connect, client, env, journal, active }
}

for (const cut of ['before:.env', 'after:.env', 'before:instance.json', 'after:instance.json']) {
  await test('first binding and rotation resume the exact prepared profile at ' + cut, async (t) => {
    const { run, select, secrets, connect, client, env, journal, active } = interruptedChange(t)
    for (const binding of [true, false]) {
      const previous = active()
      const key = binding ? client.privateKey : select()
      const target = connect.id
      assert.equal((await run('providers', { TEST_INTERRUPT: cut })).status, 78)
      assert.equal(read(env).includes('CF_CONNECT_PROFILE=' + target), cut !== 'before:.env')
      assert.equal(active()?.connect?.id, cut === 'after:instance.json' ? target : previous?.connect?.id)
      assert.ok(!read(journal).includes(key))
      assert.equal(readdirSync(secrets).length, binding ? 1 : 2)
      select() // Changing the next import cannot replace the prepared selection.
      const started = await run('start')
      assert.equal(started.status, 0, started.stderr)
      assert.equal(active()?.connect?.id, target)
      assert.ok(read(env).includes('CF_CONNECT_PROFILE=' + target))
      assert.deepEqual(readdirSync(secrets), ['connect-' + active()?.id])
      assert.equal(existsSync(journal), false)
    }
    assert.equal((await run('start')).status, 0)
  })
}

await test('an interrupted binding refuses missing or stale proof, pending sales and changed files', async (t) => {
  const { run, select, file, secrets, client, env, journal, active } = interruptedChange(t)
  const old = read(file)
  const rejected = await run('providers', { LATE_SALE: '1' })
  assert.match(rejected.stderr, /pending Connect sales/)
  assert.equal(existsSync(journal), false)
  assert.deepEqual(readdirSync(secrets), [])
  assert.equal((await run('start')).status, 0)
  assert.equal(active(), undefined)
  assert.equal((await run('providers', { TEST_INTERRUPT: 'after:.env' })).status, 78)
  const proof = read(journal)
  const prepared = read(env)
  const blocked = async (flags: Record<string, string> = {}) => {
    assert.equal((await run('start', flags)).status, 1)
    assert.equal(active(), undefined)
  }
  assert.match((await run('providers')).stderr, /Run start/)
  unlinkSync(journal)
  await blocked()
  writeFileSync(journal, proof.replace(client.id, randomUUID()), { mode: 0o600 })
  await blocked()
  writeFileSync(journal, proof)
  writeFileSync(file, old.replace(client.epoch, randomUUID()))
  await blocked()
  writeFileSync(file, old)
  writeFileSync(env, prepared.replace(client.id, randomUUID()))
  await blocked()
  writeFileSync(env, prepared)
  await blocked({ TEST_CONNECT_NOW: String(client.agreement.validUntil) })
  await blocked({ LATE_SALE: '1' })
  await blocked({ TEST_DATABASE_STATUS: JSON.stringify({ keywordPending: 1 }) })
  const mounted = join(secrets, z.string().parse(readdirSync(secrets)[0]))
  const saved = read(mounted)
  unlinkSync(mounted)
  await blocked()
  writeFileSync(mounted, saved + ' ', { mode: 0o444 })
  await blocked()
  unlinkSync(mounted)
  writeFileSync(mounted, saved, { mode: 0o444 })
  assert.equal((await run('start')).status, 0)
  select()
  assert.equal((await run('providers')).status, 0)
  const current = read(file)
  writeFileSync(journal, proof, { mode: 0o600 })
  assert.equal((await run('start')).status, 1)
  assert.equal(read(file), current)
})

await test('start explains quarantine and only repairs a missing marker for the approved backup', async (t) => {
  const { command, home, client } = controller(t)
  const marker = join(home, 'approved')
  const recovery = {
    source: 'cf1111111111111111',
    target: 'cf0000000000000000',
    epoch: client.epoch,
    check: false,
  }
  const start = (paused: boolean, at: number) => {
    writeFileSync(join(home, 'restored.json'), JSON.stringify({ ...recovery, at }))
    return command(['start', '--home', home], { TEST_DATABASE_STATUS: JSON.stringify({ paused }) })
  }
  for (const [paused, at] of [
    [true, 123],
    [false, 456],
  ] as const) {
    const result = await start(paused, at)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Restore awaits reconciliation.*resume/)
    assert.doesNotMatch(result.stderr, /Docker run failed/)
    assert.equal(existsSync(marker), false)
  }
  const resumed = await start(false, 123)
  assert.equal(resumed.status, 0, resumed.stderr)
  assert.equal(read(marker), client.epoch)
})

await test('the packaged controller checks pending Connect sales before backups and profile changes', async (t) => {
  const { command, home, bundle, secrets, connect, client, manifest, templates, file } = controller(t)
  const run = (args: string[], late = false, settings: unknown = { connect }) =>
    command(
      ['providers', '--home', home, ...args],
      { LATE_SALE: late ? '1' : '' },
      JSON.stringify(settings),
    )
  assert.match((await run([])).stderr, /permanent Connect side/)
  assert.deepEqual(readdirSync(secrets), [])
  const create = await run(['--confirm'])
  assert.equal(create.status, 0, create.stderr)
  const { providers } = z.object({ providers: ProviderSet }).parse(JSON.parse(read(file)))
  const mounted = join(secrets, 'connect-' + providers.id)
  const rejectBackup = async (values: Record<string, unknown>) => {
    const archive = join(bundle, 'pending.cfb')
    const status = { installed: true, paused: false, schema: manifest.schema, ...values }
    const result = await command(['backup', '--home', home, '--archive', archive], {
      TEST_DATABASE_STATUS: JSON.stringify(status),
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /pending Connect sales and reservations/)
    assert.equal(existsSync(archive), false)
  }
  await rejectBackup({ connect: { pending: 1 }, reserved: '0' })
  await rejectBackup({ connect: { pending: 0 }, reserved: '2' })
  await rejectBackup({ connect: { pending: 0 } })
  await rejectBackup({ reserved: '0' })
  const env = read(join(home, '.env'))
  assert.ok(env.includes('CF_CONNECT_PROFILE=' + connect.id))
  assert.ok(env.includes('CF_SERVICE_MODE=connect-local'))
  assert.ok(
    ![read(file), env, create.stdout, create.stderr].some((text) => text.includes(client.privateKey)),
  )
  const services = { home, mode: 'caddy' as const, providers }
  assert.ok(sameServices(services, templates))
  const checkStatus = async (valid: boolean, now = Date.now()) => {
    const result = await command(['status', '--home', home], {
      TEST_CONNECT_NOW: String(now),
      TEST_DATABASE_STATUS: JSON.stringify({
        installed: true,
        schema: manifest.schema,
        worker: true,
        browser: true,
        backupAt: now,
        verifiedAt: now,
      }),
    })
    assert.equal(result.status, valid ? 0 : 2, result.stderr)
    assert.ok(!result.stdout.includes(client.privateKey))
    const output = z.object({ connectProfileValid: z.boolean() }).parse(JSON.parse(result.stdout))
    assert.equal(output.connectProfileValid, valid)
  }
  await checkStatus(false, client.agreement.validUntil)
  await checkStatus(true)
  const overlay = join(home, 'connect-local.yaml')
  writeFileSync(overlay, 'changed')
  assert.equal(sameServices(services, templates), false)
  await checkStatus(false)
  copyFileSync(join(templates, 'connect-local.yaml'), overlay)
  await checkStatus(true)
  const marker = join(home, 'restored.json')
  writeFileSync(marker, '{}')
  assert.match((await run(['--disable'])).stderr, /Restore awaits reconciliation/)
  unlinkSync(marker)
  const blocked = await run(['--disable'], true)
  assert.notEqual(blocked.status, 0)
  assert.match(blocked.stderr, /pending Connect sales/)
  assert.equal(existsSync(join(home, 'provider-change.json')), false)
  assert.ok(existsSync(mounted))
  assert.equal(read(join(home, '.env')), env)
  const stop = await run(['--disable'])
  assert.equal(stop.status, 0, stop.stderr)
  assert.equal(existsSync(mounted), false)
  await rejectBackup({ connect: { pending: 1 }, reserved: '2' })
  assert.doesNotMatch(read(join(home, '.env')), /CF_CONNECT_PROFILE|CF_PROVIDER_SET/)
  assert.match(read(join(home, '.env')), /CF_SERVICE_MODE=connect-local\nCF_CONNECT_DISABLED=1/)
  assert.match((await run(['--confirm'], false, { external: true })).stderr, /Connect side is fixed/)
  assert.match(
    (await run(['--confirm'], false, { connect: { ...connect, side: 'cloud' } })).stderr,
    /Connect side is fixed/,
  )
  const reconnect = await run([])
  assert.equal(reconnect.status, 0, reconnect.stderr)
  assert.doesNotMatch(read(join(home, '.env')), /CF_CONNECT_DISABLED/)
})
