import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { makeKey } from '../../deploy/archive.ts'
import { sourceDigest } from '../../deploy/hash.ts'
import { installerPackage, runInstaller } from './run-installer.ts'

const packageInstaller = installerPackage('cf')
const id = 'cf0000000000000000'
const first = 'a'.repeat(40)
const second = 'b'.repeat(40)
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
const services = ['app', 'worker', 'browser'] as const

// What tools/package.mjs writes, with small files in place of the built programs.
function pack(dir: string, code: string, steps: number, source: object | null, note = '') {
  const templates = join(dir, 'templates')
  mkdirSync(templates, { recursive: true })
  for (const name of ['compose', 'caddy', 'maps', 'start', 'site-crawl', 'preview'])
    writeFileSync(join(templates, name + '.yaml'), name + ' ' + code)
  copyFileSync('deploy/agent-role.sql', join(templates, 'agent-role.sql'))
  mkdirSync(join(dir, 'docs'))
  writeFileSync(join(dir, 'docs/installation.md'), note)
  for (const name of services) {
    mkdirSync(join(dir, 'images', name, 'src'), { recursive: true })
    writeFileSync(join(dir, 'images', name, 'src/main.mjs'), name + ' ' + code)
  }
  mkdirSync(join(dir, 'images/app/web/assets'), { recursive: true })
  writeFileSync(join(dir, 'images/app/web/assets', code + '.js'), code)
  const pin = 'sha256:' + 'c'.repeat(64)
  const upstream = { image: 'image:1', id: pin, manifest: pin }
  const base = { node: upstream, postgres: upstream, valkey: upstream, caddy: upstream }
  writeFileSync(join(templates, 'images.json'), JSON.stringify(base))
  const images = Object.fromEntries(
    services.map((name) => [name, sourceDigest(join(dir, 'images', name))]),
  )
  const migrations = Array.from({ length: steps }, (_, index) => ({
    name: index + '.sql',
    digest: createHash('sha256').update(String(index)).digest('hex'),
  }))
  const release = {
    version: '0.0.2',
    schema: steps,
    platform: 'linux/amd64',
    postgres: 18,
    queueSchema: 49,
    keyVersion: 1,
    minimumFreeMiB: 2048,
    migrations,
    web: sourceDigest(join(dir, 'images/app/web')),
    images,
    predecessors: [{ version: '0.0.0', schema: 1, webCompatible: true, fixture: true }],
  }
  writeFileSync(join(dir, 'images/release.json'), JSON.stringify(release))
  if (source) writeFileSync(join(dir, 'source.json'), JSON.stringify(source))
  packageInstaller(dir, { 'node:child_process': resolve('tests/fast/source-docker.ts') })
  const tag = (name: string) => 'crawlfoundry.local/' + name + ':' + images[name]?.slice(0, 20)
  return {
    cli: join(dir, 'cf.mjs'),
    labels: Object.fromEntries(services.map((name) => [tag(name), images[name]])),
    replaces: { app: tag('app'), worker: tag('worker'), browser: tag('browser') },
    history: migrations.map(({ digest }, index) => index + 1 + '|' + digest),
    release,
  }
}

async function installation(t: TestContext, commit: string | undefined = first) {
  const stage = resolve('.agent-work/staging')
  mkdirSync(stage, { recursive: true })
  const parent = realpathSync(stage)
  const root = mkdtempSync(join(parent, 'cf-source-build-'))
  t.after(() => {
    if (dirname(realpathSync(root)) !== parent) throw new Error('Unexpected temporary directory')
    rmSync(root, { recursive: true, maxRetries: 3 })
  })
  const old = pack(join(root, 'dist'), 'one', 1, null)
  const home = join(root, 'home')
  mkdirSync(join(home, 'secrets'), { recursive: true, mode: 0o700 })
  chmodSync(home, 0o700)
  mkdirSync(join(home, 'web/assets'), { recursive: true })
  writeFileSync(join(home, 'web/assets/one.js'), 'one')
  writeFileSync(join(home, 'secrets/auth'), 'private')
  const shared = (name: string) => 'crawlfoundry.local/' + name + ':' + 'c'.repeat(16)
  const images = {
    CF_APP_IMAGE: old.replaces.app,
    CF_WORKER_IMAGE: old.replaces.worker,
    CF_BROWSER_IMAGE: old.replaces.browser,
    CF_POSTGRES_IMAGE: shared('postgres'),
    CF_VALKEY_IMAGE: shared('valkey'),
    CF_CADDY_IMAGE: shared('caddy'),
  }
  const instance = {
    id,
    epoch: randomUUID(),
    origin: 'https://test.example',
    port: 3120,
    mode: 'caddy',
    version: '0.0.2',
    images,
  }
  writeFileSync(join(home, 'instance.json'), JSON.stringify(instance))
  const variables = {
    ...images,
    CF_ORIGIN: instance.origin,
    CF_EPOCH: instance.epoch,
    CF_BIND: '0.0.0.0',
    CF_PORT: 443,
    CF_UPSTREAM: instance.port,
  }
  const lines = Object.entries(variables).map(([name, value]) => name + '=' + value + '\n')
  writeFileSync(join(home, '.env'), lines.join(''))
  const delivered: Record<string, string> = {}
  for (const name of ['compose.yaml', 'caddy.yaml', 'preview.yaml']) {
    copyFileSync(join(root, 'dist/templates', name), join(home, name))
    delivered[name] = createHash('sha256')
      .update(readFileSync(join(home, name)))
      .digest('hex')
  }
  const source = join(home, 'source.json')
  if (commit)
    writeFileSync(
      source,
      JSON.stringify({ build: randomUUID(), commit, changed: false, services: delivered }),
    )
  const key = join(root, 'recovery.key')
  await makeKey(key)
  const engine = join(root, 'engine.json')
  writeFileSync(engine, JSON.stringify({ images: old.labels, history: old.history }))
  const trace = join(root, 'trace')
  const archive = join(root, 'backups/before.cfb')
  const replaces = { installation: id, images: old.replaces, ...(commit && { commit }) }
  let count = 0
  // A package of the newer source beside the installed one.
  function next(change: { code?: string; steps?: number; source?: object | null; note?: string } = {}) {
    const { code = 'two', steps = 2, source: extra = {}, note } = change
    const build = { build: randomUUID(), commit: second, changed: false, replaces, ...extra }
    return pack(join(root, 'next-' + String(++count)), code, steps, extra && build, note)
  }
  async function update({ cli }: { cli: string }, status = 0, fail = '', file = archive) {
    writeFileSync(trace, '')
    const command = ['update', '--home', home, '--archive', file, '--key', key, '--offline']
    const env = { ...process.env, UPDATE_TRACE: trace, UPDATE_FAIL: fail, UPDATE_ENGINE: engine }
    const result = await runInstaller(cli, command, {
      env: { ...env, CF_RELEASE_PUBLIC_KEY: undefined, CF_RELEASE_EVIDENCE: undefined },
    })
    assert.equal(result.status, status, result.stderr + result.stdout)
    return { log: readFileSync(trace, 'utf8'), out: result.stdout, err: result.stderr }
  }
  const files = () =>
    Object.fromEntries(
      readdirSync(home, { withFileTypes: true })
        .filter((entry) => entry.isFile() && !entry.name.startsWith('.backup'))
        .map((entry) => [entry.name, readFileSync(join(home, entry.name), 'utf8')]),
    )
  return { home, key, archive, engine, instance, source, replaces, next, update, files }
}

await test('a newer build of the same checkout updates its installation and keeps data and keys', async (t) => {
  const i = await installation(t)
  const key = readFileSync(i.key)
  const next = i.next()
  const { log, out } = await i.update(next)
  // The backup is written, restored and migrated on a copy before the database changes.
  const order = ['drain', 'dump', 'restore', 'verified', 'stop', 'migrate', 'restart']
  const seen = order.map((step) => log.search(new RegExp('^(operator\\.)?' + step + '$', 'm')))
  assert.deepEqual(
    seen,
    seen.toSorted((a, b) => a - b),
    log,
  )
  assert.ok(!seen.includes(-1), log)
  assert.match(out, /"from":"0.0.2","version":"0.0.2","schema":2/)
  assert.ok(existsSync(i.archive))
  assert.equal(existsSync(join(i.home, 'update.json')), false)
  const { images, ...rest } = json(join(i.home, 'instance.json'))
  const { images: before, ...unchanged } = i.instance
  assert.deepEqual(rest, unchanged)
  assert.deepEqual(images, {
    ...before,
    CF_APP_IMAGE: next.replaces.app,
    CF_WORKER_IMAGE: next.replaces.worker,
    CF_BROWSER_IMAGE: next.replaces.browser,
  })
  assert.equal(readFileSync(join(i.home, 'secrets/auth'), 'utf8'), 'private')
  assert.deepEqual(readFileSync(i.key), key)
  assert.equal(readFileSync(join(i.home, 'compose.yaml'), 'utf8'), 'compose two')
  assert.equal(readFileSync(join(i.home, 'web/assets/one.js'), 'utf8'), 'one')
  assert.equal(json(i.source).commit, second)

  // The next update starts from what this one recorded, also without new migrations.
  const third = 'd'.repeat(40)
  const replaces = { installation: id, images: next.replaces, commit: second }
  await i.update(i.next({ code: 'three', source: { commit: third, replaces } }), 0, '', i.archive + '2')
  assert.equal(readFileSync(join(i.home, 'compose.yaml'), 'utf8'), 'compose three')
  assert.equal(json(i.source).commit, third)
})

await test('a failure before the migration keeps the installed version running', async (t) => {
  const i = await installation(t)
  const before = i.files()
  const { log } = await i.update(i.next(), 1, 'restore')
  assert.match(log, /operator\.drain[\s\S]*operator\.restart/)
  assert.doesNotMatch(log, /operator\.migrate|^stop$/m)
  assert.deepEqual(i.files(), before)
  // Nothing remains that would hinder the next attempt.
  await i.update(i.next(), 0, '', i.archive + '2')
})

await test('an update stopped at the migration continues with its own package only', async (t) => {
  const i = await installation(t)
  const next = i.next()
  await i.update(next, 1, 'migrate')
  assert.equal(json(join(i.home, 'update.json')).phase, 'migrate')
  const other = await i.update(i.next({ code: 'other' }), 1)
  assert.match(other.err, /original package/)
  const { log } = await i.update(next)
  assert.doesNotMatch(log, /^dump$/m)
  assert.equal(readFileSync(join(i.home, 'compose.yaml'), 'utf8'), 'compose two')
})

await test('a package built here is refused for every other installation, state and older source', async (t) => {
  const i = await installation(t)
  const before = i.files()
  const { images } = i.replaces
  const wrong = { ...images, app: images.app.replace(/.$/, (last) => (last === '0' ? '1' : '0')) }
  const refusals: [ReturnType<typeof i.next>, RegExp][] = [
    [
      i.next({ source: { replaces: { ...i.replaces, installation: 'cf1111111111111111' } } }),
      /another installation/,
    ],
    [i.next({ source: { replaces: { ...i.replaces, images: wrong } } }), /another state/],
    [i.next({ source: { replaces: { ...i.replaces, commit: second } } }), /newer/],
    [i.next({ source: { replaces: { installation: id, images } } }), /newer/],
    // A new installation and a plain package say nothing about this one.
    [i.next({ source: { replaces: undefined } }), /start\.mjs --update/],
    [i.next({ source: null }), /start\.mjs --update/],
  ]
  for (const [next, reason] of refusals) {
    const { err, log } = await i.update(next, 1)
    assert.match(err, reason)
    assert.doesNotMatch(log, /drain|dump/)
    assert.deepEqual(i.files(), before)
  }
  const engine = json(i.engine) as { history: string[] }
  for (const history of [['1|' + 'e'.repeat(64)], [...engine.history, '2|' + 'e'.repeat(64)]]) {
    writeFileSync(i.engine, JSON.stringify({ ...engine, history }))
    assert.match((await i.update(i.next(), 1)).err, /do not continue the database/)
  }
})

await test('without a recorded commit only new migrations prove a newer source', async (t) => {
  const i = await installation(t, '')
  const source = { replaces: { installation: id, images: i.replaces.images } }
  assert.match((await i.update(i.next({ steps: 1, source }), 1)).err, /newer/)
  // The service files of such an installation are unknown, so they must match the package.
  assert.match((await i.update(i.next({ source }), 1)).err, /changed service definitions/)
  for (const name of ['compose', 'caddy', 'preview'])
    writeFileSync(join(i.home, name + '.yaml'), name + ' two')
  await i.update(i.next({ source }))
  assert.equal(json(i.source).commit, second)
})

await test('an installation without a recorded commit learns it from a build with the same programs', async (t) => {
  const i = await installation(t, '')
  const source = { replaces: { installation: id, images: i.replaces.images } }
  assert.match((await i.update(i.next({ code: 'one', steps: 1, source }))).out, /"unchanged":true/)
  assert.equal(json(i.source).commit, second)
})

await test('own changes to a service file stop the update', async (t) => {
  const i = await installation(t)
  writeFileSync(join(i.home, 'compose.yaml'), 'compose changed by hand')
  const { err, log } = await i.update(i.next(), 1)
  assert.match(err, /changed service definitions/)
  assert.doesNotMatch(log, /drain/)
})

await test('commits that change no service need neither a backup nor a pause', async (t) => {
  const i = await installation(t)
  const { log, out } = await i.update(i.next({ code: 'one', steps: 1, note: 'corrected guide' }))
  assert.match(out, /"unchanged":true/)
  assert.doesNotMatch(log, /drain|dump|stop/)
  assert.equal(existsSync(i.archive), false)
  assert.equal(json(i.source).commit, second)
})
