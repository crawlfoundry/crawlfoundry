import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { adapters } from '@crawlfoundry/core/providers'
import { productionProviders } from '../../apps/server/src/production-providers.ts'
import { makeKey, seal, unlock } from '../../deploy/archive.ts'
import { Upstream } from '../../deploy/manifest.ts'
import {
  Tracking,
  accountsSql,
  checkTrackingSql,
  clusterSql,
  migrationSql,
  publishTrackingKeys,
  trackingKeys,
} from '../../deploy/tracking.ts'

async function fixture() {
  const base = resolve('.agent-work/staging')
  await mkdir(base, { recursive: true })
  const parent = await realpath(base)
  const home = await mkdtemp(join(parent, 'tracking-profile-'))
  return {
    home,
    async [Symbol.asyncDispose]() {
      assert.equal(dirname(home), parent)
      assert.equal(await realpath(home), home)
      await rm(home, { recursive: true, maxRetries: 3 })
    },
  }
}

const origin = 'https://controller.example'
const epoch = randomUUID()
const profile = Tracking.parse({ id: randomUUID(), version: '3.5.1', state: 'preparing' })

await test('an interrupted tracking setup rotates a partial or complete read-only pair before activation', async () => {
  await using f = await fixture()
  const instance = { home: f.home, origin, epoch }
  const dir = join(f.home, 'secrets')
  await mkdir(dir, { mode: 0o700 })
  const names = ['tracking', 'umami'] as const
  const check = async (keys: ReturnType<typeof trackingKeys>) => {
    assert.deepEqual((await readdir(dir)).sort(), names)
    for (const name of names) {
      const path = join(dir, name)
      assert.equal((await stat(path)).mode & 0o222, 0)
      assert.ok((await readFile(path, 'utf8')) === JSON.stringify(keys[name]) + '\n')
    }
  }
  let previous = publishTrackingKeys(instance, profile)
  await check(previous)
  for (const missing of [undefined, ...names]) {
    if (missing) await unlink(join(dir, missing))
    const next = publishTrackingKeys(instance, profile)
    await check(next)
    assert.ok(next.tracking.password !== previous.tracking.password)
    assert.ok(next.umami.database !== previous.umami.database)
    assert.ok(next.umami.appSecret !== previous.umami.appSecret)
    previous = next
  }
  assert.throws(() => publishTrackingKeys(instance, { ...profile, state: 'enabled' }))
  assert.throws(() => publishTrackingKeys(instance, { ...profile, id: randomUUID() }))
  assert.throws(() => publishTrackingKeys({ ...instance, epoch: randomUUID() }, profile))
  await link(join(dir, 'tracking'), join(f.home, 'other'))
  assert.throws(() => publishTrackingKeys(instance, profile), /inactive tracking credentials/)
  await check(previous)
})

await test('tracking is a separate internal opt-in bound to the installation and technical login', async () => {
  await using f = await fixture()
  const env = { CF_TRACKING_ID: profile.id }
  const keys = trackingKeys(profile.id, origin, epoch)
  const path = join(f.home, 'tracking')
  const write = (value: unknown) => writeFile(path, JSON.stringify(value), { mode: 0o600 })
  await assert.rejects(productionProviders(origin, epoch, env, f.home))
  await write(keys.tracking)
  assert.deepEqual(await productionProviders(origin, epoch, {}, f.home), {})
  const options = await productionProviders(origin, epoch, env, f.home)
  assert.deepEqual(options, {
    tracking: { address: 'http://umami:3000', username: 'cftracking', password: keys.tracking.password },
  })
  assert.deepEqual(adapters(options).providers, ['tracking'])
  assert.notEqual(keys.umami.database, keys.umami.appSecret)
  assert.notEqual(keys.tracking.password, keys.umami.database)
  assert.notEqual(keys.tracking.password, keys.umami.appSecret)
  const next = trackingKeys(profile.id, origin, epoch)
  assert.notEqual(keys.tracking.password, next.tracking.password)
  assert.notEqual(keys.umami.appSecret, next.umami.appSecret)
  assert.notEqual(keys.umami.database, next.umami.database)
  for (const value of [
    keys.umami,
    { ...keys.tracking, origin: 'https://elsewhere.example' },
    { ...keys.tracking, id: randomUUID() },
    { ...keys.tracking, epoch: randomUUID() },
    { ...keys.tracking, username: 'admin' },
    { ...keys.tracking, address: 'https://elsewhere.example' },
    { ...keys.tracking, proxyVisitor: true },
    { ...keys.tracking, password: 'bad' },
  ]) {
    await write(value)
    await assert.rejects(productionProviders(origin, epoch, env, f.home), {
      message: 'Invalid or missing provider configuration for this installation',
    })
  }
})

await test('the internal image never publishes a port, starts a migrator or gets the app login', async () => {
  const template = (name: string) => readFile(join('deploy', 'templates', name), 'utf8')
  const image = Upstream.parse(JSON.parse(await template('images.json'))).umami
  assert.deepEqual(image, {
    image: 'ghcr.io/umami-software/umami:3.5.1',
    manifest: 'sha256:1a925990b31b11674af0236bc8ce3bc7a43606327a756a59208942f2f92f99ad',
    id: 'sha256:f5394ebf7f0e387403e2bf6724795e3ec8e15894c72060c741da26c5b78c8783',
  })
  assert.doesNotMatch(await template('compose.yaml'), /umami|tracking/i)
  const overlay = await template('tracking.yaml')
  assert.doesNotMatch(
    overlay,
    /\b(ports|network_mode|build|DATABASE_URL|APP_SECRET|privileged):|start-docker/,
  )
  const service = overlay.split('  umami:')[1]?.split('\nsecrets:')[0]
  assert.ok(service)
  assert.match(service, /networks: \[state\]/)
  assert.match(service, /entrypoint: \[node, \/run\/tracking.mjs, serve\]/)
  assert.match(service, /secrets: \[umami\]/)
  assert.doesNotMatch(service, /secrets: \[tracking\]|frontend|outbound|migrate/)
  for (const key of ['DISABLE_TELEMETRY', 'DISABLE_UPDATES', 'NEXT_TELEMETRY_DISABLED'])
    assert.ok(service.includes(key + ": '1'"))
})

await test('provisioning rejects unexpected identities and generates no login for a quarantined copy', () => {
  const invalid = "invalid' OR TRUE"
  assert.throws(() => Tracking.parse({ ...profile, version: 'latest' }))
  assert.throws(() => Tracking.parse({ ...profile, password: invalid }))
  assert.throws(() => clusterSql({ ...profile, id: invalid }))
  assert.throws(() => accountsSql(invalid))
  assert.throws(() => checkTrackingSql(invalid))
  assert.throws(() => migrationSql(invalid))
  const keys = trackingKeys(profile.id, origin, epoch)
  assert.match(clusterSql(profile), /CREATE DATABASE cf_umami OWNER cf_umami_owner/)
  assert.doesNotMatch(clusterSql({ ...profile, state: 'disabled' }), /CREATE DATABASE/)
  assert.match(migrationSql(keys.umami.database), /VALID UNTIL/)
  assert.match(migrationSql(), /NOLOGIN PASSWORD NULL/)
  assert.match(accountsSql(profile.id, keys), /ALTER ROLE cf_umami LOGIN PASSWORD/)
  const quarantined = accountsSql(profile.id)
  assert.doesNotMatch(quarantined, /GRANT CONNECT| LOGIN PASSWORD/)
  assert.match(quarantined, /deleted_at=clock_timestamp/)
  assert.match(quarantined, /DELETE FROM public.api_key/)
})

await test('one authenticated archive binds two complete database streams and their tracking identity', async () => {
  await using f = await fixture()
  const assets = join(f.home, 'assets')
  const key = join(f.home, 'recovery', 'key')
  const target = join(f.home, 'archives', 'paired.cfb')
  await mkdir(assets)
  await makeKey(key)
  const main = Buffer.concat([Buffer.from('PGDMP'), randomBytes(327712)])
  const secondary = Buffer.concat([Buffer.from('PGDMP'), randomBytes(198311)])
  const tracking = { version: profile.version, id: profile.id }
  const metadata = { version: '0.0.2', schema: 14, source: 'cf9081726354453627', at: Date.now() }
  const part = (finished: Promise<void>) => ({
    database: Readable.from([secondary.subarray(0, 3), secondary.subarray(3)]),
    finished,
  })
  const save = (path: string, done = Promise.resolve()) =>
    seal(
      path,
      key,
      assets,
      { ...metadata, tracking },
      Readable.from([main.subarray(0, 461), main.subarray(461)]),
      Promise.resolve(),
      part(done),
    )
  await save(target)
  const bytes = await readFile(target)
  assert.ok(!bytes.includes(main) && !bytes.includes(secondary) && !bytes.includes(profile.id))
  {
    await using copy = await unlock(target, key, f.home)
    assert.deepEqual(copy.info.tracking, tracking)
    assert.ok(copy.tracking)
    const [a, b] = await Promise.all([buffer(copy.database()), buffer(copy.tracking())])
    assert.deepEqual(a, main)
    assert.deepEqual(b, secondary)
  }
  for (const index of [9, Math.floor(main.length / 3), bytes.length - 64, bytes.length - 18]) {
    const damaged = Buffer.from(bytes)
    damaged[index] = (damaged[index] ?? 0) ^ 1
    const path = join(f.home, 'damaged')
    await writeFile(path, damaged)
    await assert.rejects(unlock(path, key, f.home))
  }
  const other = target + '.new'
  await assert.rejects(
    seal(other, key, assets, { ...metadata, tracking }, Readable.from([main]), Promise.resolve()),
  )
  await assert.rejects(
    seal(
      other,
      key,
      assets,
      metadata,
      Readable.from([main]),
      Promise.resolve(),
      part(Promise.resolve()),
    ),
  )
  const failed = Promise.reject(new Error('secondary failed'))
  failed.catch(() => undefined)
  await assert.rejects(save(other, failed), /secondary failed/)
  assert.deepEqual(await readdir(dirname(target)), ['paired.cfb'])
})
