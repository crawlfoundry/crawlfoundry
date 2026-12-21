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
import { buildSync } from 'esbuild'
import { z } from 'zod'
import { connectSettings } from '../connect-profile.ts'
import { signedBundle } from './signed-bundle.ts'
import {
  ProviderSet,
  prepareProviders,
  prepareAutocomplete,
  readProviders,
  providerTemplates,
  providerServices,
  removeProviderFiles,
  checkConnectFile,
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
  assert.throws(() => checkConnectFile({ ...local, epoch: randomUUID() }))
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
  checkConnectFile({ ...target, providers: stopped })
  chmodSync(staged, 0o600)
  writeFileSync(staged, JSON.stringify({ ...client, payer: randomUUID() }))
  assert.throws(() => checkConnectFile({ ...target, providers: stopped }), /private Connect file/)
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

function controller(t: TestContext) {
  const { home, bundle, secrets, connect, client, manifest } = setup(t)
  const mock = join(bundle, 'docker.mjs')
  const cli = join(bundle, 'cf.mjs')
  const templates = join(bundle, 'templates')
  for (const name of ['images.json', 'connect-local.yaml'])
    copyFileSync(join('deploy/templates', name), join(templates, name))
  writeFileSync(
    mock,
    `
    export function spawn(){throw new Error('Unexpected spawn')}
    let stopped=false
    export function spawnSync(command,args,options){
      if(command!=='docker')throw new Error('Unexpected command')
      const ok=(stdout='')=>({status:0,stdout})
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
      if(args[0]==='run' && JSON.parse(options.input).action==='backup_failed')return ok('{}')
      if(args[0]==='run' && JSON.parse(options.input).action==='status')
        return ok(process.env.TEST_DATABASE_STATUS || JSON.stringify({installed:true,paused:false,connect:{
          simulation:false,direct:false,approved:false,pending:stopped && process.env.LATE_SALE?1:0}}))
      if(args[0]==='run' && JSON.parse(options.input).action==='approved'){
        if(JSON.parse(process.env.TEST_DATABASE_STATUS).paused)return {status:1}
        return ok(JSON.stringify({approved:JSON.parse(options.input).backupAt===123}))
      }
      if(args[0]!=='compose')throw new Error('Unexpected operation')
      if(args.includes('stop'))stopped=true
      return ok(args.includes('ps')?'app':'')
    }
  `,
  )
  buildSync({
    entryPoints: ['deploy/cf.ts'],
    platform: 'node',
    bundle: true,
    target: 'node24',
    format: 'esm',
    outfile: cli,
    alias: { 'node:child_process': mock },
  })
  const file = join(home, 'instance.json')
  const images = Object.fromEntries(
    ['app', 'worker', 'browser', 'postgres', 'valkey', 'caddy'].map((name) => [
      'CF_' + name.toUpperCase() + '_IMAGE',
      'crawlfoundry.local/' + name + ':' + 'a'.repeat(20),
    ]),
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
  return { cli, home, bundle, secrets, connect, client, manifest, templates, file }
}

await test('start explains quarantine and only repairs a missing marker for the approved backup', (t) => {
  const { cli, home, client } = controller(t)
  const marker = join(home, 'approved')
  const recovery = {
    source: 'cf1111111111111111',
    target: 'cf0000000000000000',
    epoch: client.epoch,
    check: false,
  }
  const start = (paused: boolean, at: number) => {
    writeFileSync(join(home, 'restored.json'), JSON.stringify({ ...recovery, at }))
    return spawnSync(process.execPath, [cli, 'start', '--home', home], {
      encoding: 'utf8',
      env: { ...process.env, TEST_DATABASE_STATUS: JSON.stringify({ paused }) },
    })
  }
  for (const result of [start(true, 123), start(false, 456)]) {
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Restore awaits reconciliation.*resume/)
    assert.doesNotMatch(result.stderr, /Docker run failed/)
    assert.equal(existsSync(marker), false)
  }
  const resumed = start(false, 123)
  assert.equal(resumed.status, 0, resumed.stderr)
  assert.equal(read(marker), client.epoch)
})

await test('the packaged controller checks pending Connect sales before backups and profile changes', (t) => {
  const { cli, home, bundle, secrets, connect, client, manifest, templates, file } = controller(t)
  const run = (args: string[], late = false, settings: unknown = { connect }) =>
    spawnSync(process.execPath, [cli, 'providers', '--home', home, ...args], {
      encoding: 'utf8',
      input: JSON.stringify(settings),
      env: { ...process.env, LATE_SALE: late ? '1' : '' },
    })
  assert.match(run([]).stderr, /permanent Connect side/)
  assert.deepEqual(readdirSync(secrets), [])
  const create = run(['--confirm'])
  assert.equal(create.status, 0, create.stderr)
  const { providers } = z.object({ providers: ProviderSet }).parse(JSON.parse(read(file)))
  const mounted = join(secrets, 'connect-' + providers.id)
  const rejectBackup = (values: Record<string, unknown>) => {
    const archive = join(bundle, 'pending.cfb')
    const status = { installed: true, paused: false, schema: manifest.schema, ...values }
    const result = spawnSync(process.execPath, [cli, 'backup', '--home', home, '--archive', archive], {
      encoding: 'utf8',
      env: { ...process.env, TEST_DATABASE_STATUS: JSON.stringify(status) },
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /pending Connect sales and reservations/)
    assert.equal(existsSync(archive), false)
  }
  rejectBackup({ connect: { pending: 1 }, reserved: '0' })
  rejectBackup({ connect: { pending: 0 }, reserved: '2' })
  rejectBackup({ connect: { pending: 0 } })
  rejectBackup({ reserved: '0' })
  const env = read(join(home, '.env'))
  assert.ok(env.includes('CF_CONNECT_PROFILE=' + connect.id))
  assert.ok(env.includes('CF_SERVICE_MODE=connect-local'))
  assert.ok(
    ![read(file), env, create.stdout, create.stderr].some((text) => text.includes(client.privateKey)),
  )
  const services = { home, mode: 'caddy' as const, providers }
  assert.ok(sameServices(services, templates))
  const overlay = join(home, 'connect-local.yaml')
  writeFileSync(overlay, 'changed')
  assert.equal(sameServices(services, templates), false)
  copyFileSync(join(templates, 'connect-local.yaml'), overlay)
  const marker = join(home, 'restored.json')
  writeFileSync(marker, '{}')
  assert.match(run(['--disable']).stderr, /Restore awaits reconciliation/)
  unlinkSync(marker)
  const blocked = run(['--disable'], true)
  assert.notEqual(blocked.status, 0)
  assert.match(blocked.stderr, /pending Connect sales/)
  assert.ok(existsSync(mounted))
  assert.equal(read(join(home, '.env')), env)
  const stop = run(['--disable'])
  assert.equal(stop.status, 0, stop.stderr)
  assert.equal(existsSync(mounted), false)
  rejectBackup({ connect: { pending: 1 }, reserved: '2' })
  assert.doesNotMatch(read(join(home, '.env')), /CF_CONNECT_PROFILE|CF_PROVIDER_SET/)
  assert.match(read(join(home, '.env')), /CF_SERVICE_MODE=connect-local\nCF_CONNECT_DISABLED=1/)
  assert.match(run(['--confirm'], false, { external: true }).stderr, /Connect side is fixed/)
  assert.match(
    run(['--confirm'], false, { connect: { ...connect, side: 'cloud' } }).stderr,
    /Connect side is fixed/,
  )
  const reconnect = run([])
  assert.equal(reconnect.status, 0, reconnect.stderr)
  assert.doesNotMatch(read(join(home, '.env')), /CF_CONNECT_DISABLED/)
})
