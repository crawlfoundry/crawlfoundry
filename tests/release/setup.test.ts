import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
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
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { sourceDigest } from '../../deploy/hash.ts'
import { proxyDefinition } from '../../deploy/proxy.ts'
import { installerPackage, runInstaller } from '../fast/run-installer.ts'

const hash = 'a'.repeat(64)

const packageInstaller = installerPackage('cf')
// Bundle the real CLI with a simulated engine. No Docker daemon or network.
function controller(t: TestContext) {
  const stage = resolve('.agent-work/staging')
  mkdirSync(stage, { recursive: true })
  const parent = realpathSync(stage)
  const root = mkdtempSync(join(parent, 'setup-'))
  t.after(() => {
    assert.equal(dirname(realpathSync(root)), parent)
    rmSync(root, { recursive: true, maxRetries: 3 })
  })
  const templates = join(root, 'templates')
  const trace = join(root, 'commands')
  const mock = join(root, 'docker.mjs')
  mkdirSync(join(root, 'images'))
  cpSync('deploy/templates', templates, { recursive: true })
  writeFileSync(
    join(root, 'images/release.json'),
    JSON.stringify({
      version: '1.0.0',
      schema: 1,
      postgres: 18,
      queueSchema: 49,
      platform: 'linux/amd64',
      keyVersion: 1,
      migrations: [{ name: 'one.sql', digest: hash }],
      minimumFreeMiB: 2048,
      web: hash,
      images: { app: hash, browser: hash, worker: hash },
      predecessors: [],
    }),
  )
  writeFileSync(
    mock,
    `
    import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
    import { join } from 'node:path'
    export function spawn() { throw new Error('Unexpected spawn') }
    export function spawnSync(command, args, options) {
      const ok = (stdout = '') => ({ status: 0, stdout })
      const engine = process.env.ENGINE
      appendFileSync(join(import.meta.dirname, 'commands'), args.join(' ') + '\\n')
      if (engine === 'missing')
        return { status: null, error: Object.assign(new Error(), { code: 'ENOENT' }) }
      if (args[0] === 'context') return ok('unix:///mock')
      if (args[0] === 'version') return engine === 'stopped' ? { status: 1 } : ok('linux/amd64')
      const pulled = join(import.meta.dirname, 'pulled')
      if (args.at(-2) === 'pull') writeFileSync(pulled, options.input)
      if (args[0] === 'image') return existsSync(pulled) ? ok('sha256:image') : { status: 1 }
      if (args.at(-1) === 'src/operator.mjs') {
        appendFileSync(join(import.meta.dirname, 'commands'), options.input + '\\n')
        return ok(JSON.stringify({ code: 'ticket' }))
      }
      if (args.at(-1).includes('--sync-only')) return ok('t\\non')
      if (args.includes('--services')) return ok('app\\npostgres\\nworker')
      if (args.at(-1) === 'browser' && args.includes('-q')) return ok('b'.repeat(64))
      // running: the app is up. refused: the GitHub service does not start.
      if (args.at(-1) === 'app' && args.includes('-q') && engine !== 'ready') return ok('c'.repeat(64))
      if (engine === 'refused' && args.at(-1) === 'github' && args.includes('up')) return { status: 1 }
      return ok()
    }
  `,
  )
  packageInstaller(root, { 'node:child_process': mock })
  const home = join(root, 'home')
  async function run(args: string[], engine = 'ready', image?: string) {
    writeFileSync(trace, '')
    const { status, stderr } = await runInstaller(join(root, 'cf.mjs'), [...args, '--home', home], {
      env: { ...process.env, ENGINE: engine, ...(image && { CRAWLFOUNDRY_IMAGE: image }) },
    })
    return { status, stderr, trace: readFileSync(trace, 'utf8') }
  }
  function installed(patch: { mode?: 'caddy' | 'nginx'; origin?: string } = {}) {
    mkdirSync(join(home, 'secrets'), { recursive: true, mode: 0o700 })
    for (const name of ['compose.yaml', 'caddy.yaml', 'nginx.yaml', 'site-crawl.yaml'])
      copyFileSync(join(templates, name), join(home, name))
    const images = Object.fromEntries(
      ['app', 'worker', 'browser', 'postgres', 'valkey', 'caddy'].map((name) => [
        'CF_' + name.toUpperCase() + '_IMAGE',
        'crawlfoundry.local/' + name + ':' + hash.slice(0, 20),
      ]),
    )
    writeFileSync(
      join(home, 'instance.json'),
      JSON.stringify({
        id: 'cf0000000000000000',
        epoch: randomUUID(),
        mode: 'caddy',
        version: '1.0.0',
        images,
        origin: 'http://127.0.0.1:3100',
        port: 3110,
        ...patch,
      }),
    )
  }
  // The same files as in the installer image of tools/release-images.mjs.
  function publish() {
    const web = join(root, 'images/app/web')
    mkdirSync(join(web, 'assets'), { recursive: true })
    writeFileSync(join(web, 'assets/page.js'), 'page')
    const file = join(root, 'images/release.json')
    const release = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    writeFileSync(file, JSON.stringify({ ...release, web: sourceDigest(web) }))
    const images = Object.fromEntries(
      ['app', 'worker', 'browser', 'postgres', 'valkey', 'caddy'].map((name) => [
        name,
        'registry.example:5000/crawlfoundry/' + name + '@sha256:' + hash,
      ]),
    )
    writeFileSync(
      join(root, 'images/published.json'),
      JSON.stringify({ platforms: ['linux/amd64', 'linux/arm64'], images }),
    )
    return images
  }
  return { root, home, run, installed, publish }
}

async function occupiedPort(t: TestContext) {
  const server = createServer((socket) => socket.destroy())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return address.port
}

await test('setup names a missing program, a stopped engine and an occupied port before changing anything', async (t) => {
  const { home, run } = controller(t)
  const missing = await run(['install'], 'missing')
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /^Docker was not found\. Install Docker Desktop/)
  const stopped = await run(['install'], 'stopped')
  assert.equal(stopped.status, 1)
  assert.match(stopped.stderr, /^The Docker engine does not answer/)
  const port = await occupiedPort(t)
  const occupied = await run(['install', '--origin', 'http://127.0.0.1:' + port])
  assert.equal(occupied.status, 1)
  assert.match(occupied.stderr, new RegExp('^Port ' + port + ' is already in use'))
  assert.doesNotMatch(occupied.trace, /^(?:build|pull|compose --project-name)/m)
  assert.equal(existsSync(home), false)
  const absent = await run(['status'])
  assert.equal(absent.status, 1)
  assert.match(absent.stderr, /^No installation in .*run install first/)
})

await test('stop lets the database finish its checkpoint after all other services', async (t) => {
  const { run, installed } = controller(t)
  installed()
  const { status, stderr, trace } = await run(['stop'])
  assert.equal(status, 0, stderr)
  const stops = trace.split('\n').filter((line) => / stop --timeout /.test(line))
  assert.equal(stops.length, 2)
  assert.match(stops[0]!, / stop --timeout 75 app worker$/)
  assert.match(stops[1]!, / stop --timeout 300 postgres$/)
})

await test('the published installer refuses to write backups and keys into its own container', async (t) => {
  const { run, installed } = controller(t)
  installed()
  const folder = '/cf-not-mounted'
  for (const args of [
    ['update', '--archive', folder + '/a.cfb'],
    ['backup', '--archive', folder + '/a.cfb'],
    ['snapshot', '--directory', folder],
    ['recovery-key', '--directory', folder],
  ]) {
    const refused = await run(args, 'ready', 'sha256:' + hash)
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /cf-not-mounted is not mounted .* -v /, args[0])
    // Nothing was paused, stopped or created before the refusal.
    assert.equal(refused.trace, '')
    assert.equal(existsSync(folder), false)
  }
})

await test('website crawls need a contact and only replace the fetch service', async (t) => {
  const { home, run, installed } = controller(t)
  installed()
  const settings = () => readFileSync(join(home, 'instance.json'), 'utf8')
  const before = settings()
  for (const args of [[], ['--contact', 'crawler@site.example', '--disable']]) {
    const refused = await run(['crawler', ...args])
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /exactly one of --contact EMAIL or --disable/)
  }
  assert.equal((await run(['crawler', '--contact', 'no address'])).status, 1)
  assert.equal(settings(), before)
  const enabled = await run(['crawler', '--contact', 'crawler@site.example'])
  assert.equal(enabled.status, 0, enabled.stderr)
  assert.match(readFileSync(join(home, '.env'), 'utf8'), /^CF_CRAWL_CONTACT=crawler@site\.example$/m)
  const started = enabled.trace.split('\n').filter((line) => line.includes(' up -d '))
  assert.equal(started.length, 1)
  assert.match(started[0]!, /-f site-crawl\.yaml .* --no-deps browser$/)
  const disabled = await run(['crawler', '--disable'])
  assert.equal(disabled.status, 0, disabled.stderr)
  assert.doesNotMatch(readFileSync(join(home, '.env'), 'utf8'), /CF_CRAWL_CONTACT/)
  assert.doesNotMatch(settings(), /siteCrawl/)
  assert.doesNotMatch(disabled.trace, /site-crawl\.yaml .* up -d /)
})

await test('GitHub turns on without any input and keeps its keys when it is turned off', async (t) => {
  const { home, run, installed } = controller(t)
  // Port 1 is free everywhere, start checks it.
  installed({ origin: 'http://127.0.0.1:1' })
  const definition = join(home, 'github.yaml')
  const settings = () =>
    JSON.parse(readFileSync(join(home, 'instance.json'), 'utf8')) as { github?: true }
  const before = settings()
  const lines = (trace: string, part: string) => trace.split('\n').filter((l) => l.includes(part))

  assert.equal((await run(['github', '--offline'])).status, 1)
  const idle = await run(['github', '--disable'], 'running')
  assert.equal(idle.status, 0, idle.stderr)
  assert.doesNotMatch(idle.trace, /^compose --project-name/m)

  // A service that does not start leaves the installation as it was.
  const refused = await run(['github'], 'refused')
  assert.equal(refused.status, 1)
  assert.deepEqual(settings(), before)
  assert.equal(existsSync(definition), false)
  assert.equal(lines(refused.trace, '-f github.yaml rm --stop --force github').length, 1)
  assert.ok(!lines(refused.trace, ' up -d ').some((l) => /github\.yaml .* app$/.test(l)))

  const enabled = await run(['github'], 'running')
  assert.equal(enabled.status, 0, enabled.stderr)
  assert.deepEqual(settings(), { ...before, github: true })
  const [service, app, ...others] = lines(enabled.trace, ' up -d ')
  assert.match(service!, /-f github\.yaml up .* --no-deps github$/)
  assert.match(app!, /-f github\.yaml up .* --no-deps app$/)
  assert.deepEqual(others, [])

  // The app starts first and also without the service.
  for (const engine of ['ready', 'refused']) {
    const started = await run(['start'], engine)
    assert.equal(started.status, 0, started.stderr)
    const order = lines(started.trace, ' up -d ').map((l) => l.split(' ').at(-1))
    assert.deepEqual(order, ['browser', 'app', 'github', 'proxy'])
    const stopped = lines(started.trace, ' stop --timeout ').some((l) => l.endsWith(' github'))
    assert.equal(stopped, engine === 'refused')
    assert.equal(/unavailable: github\./.test(started.stderr), engine === 'refused')
  }

  const disabled = await run(['github', '--disable'], 'running')
  assert.equal(disabled.status, 0, disabled.stderr)
  assert.deepEqual(settings(), before)
  assert.equal(existsSync(definition), false)
  const [plain] = lines(disabled.trace, ' up -d ')
  assert.doesNotMatch(plain!, /github/)
  assert.ok(disabled.trace.indexOf(plain!) < disabled.trace.indexOf(' rm --stop --force github'))
  assert.doesNotMatch(disabled.trace, /volume| down /)

  // Turning it on again needs no new app: the same volumes, nothing removed.
  const again = await run(['github'], 'running')
  assert.equal(again.status, 0, again.stderr)
  assert.deepEqual(settings(), { ...before, github: true })
  assert.doesNotMatch(again.trace, /volume| down | rm /)
  assert.equal((await run(['github', '--disable'], 'running')).status, 0)

  // An interrupted switch is finished by the same command.
  writeFileSync(definition, readFileSync('deploy/templates/github.yaml'))
  const repeated = await run(['github', '--disable'], 'running')
  assert.equal(repeated.status, 0, repeated.stderr)
  assert.equal(existsSync(definition), false)
  assert.match(repeated.trace, / rm --stop --force github$/m)
})

await test('GitHub stays off until Nginx keeps its sign-ins out of the log', async (t) => {
  const { home, run, installed } = controller(t)
  const origin = 'https://seo.site.example'
  installed({ mode: 'nginx', origin })
  const file = join(home, 'nginx-location.conf')
  const settings = () => readFileSync(join(home, 'instance.json'), 'utf8')
  const safe = proxyDefinition('nginx', origin, 3110).content
  const earlier = proxyDefinition('nginx', origin, 3110, false).content
  assert.match(
    safe,
    /location \^~ \/api\/v1\/github\/ \{\n {2}access_log off;\n {2}error_log \/dev\/null;/,
  )
  assert.doesNotMatch(earlier, /github/)

  // An installation from before writes the rule and names the step first.
  writeFileSync(file, earlier)
  const first = await run(['github'], 'running')
  assert.equal(first.status, 1)
  assert.match(first.stderr, /GitHub stays off.* log .*nginx -t, reload Nginx and then repeat/)
  assert.equal(readFileSync(file, 'utf8'), safe)
  assert.doesNotMatch(settings(), /github/)
  assert.doesNotMatch(first.trace, / up -d /)
  const second = await run(['github'])
  assert.equal(second.status, 0, second.stderr)
  assert.match(settings(), /github/)
  // Without a running app nothing starts before the next start.
  assert.doesNotMatch(second.trace, / up -d /)
  // The rule stays, so turning GitHub on again needs no further step.
  assert.equal((await run(['github', '--disable'])).status, 0)
  assert.equal(readFileSync(file, 'utf8'), safe)
  assert.equal((await run(['github'])).status, 0)
  assert.equal((await run(['github', '--disable'])).status, 0)

  // Somebody else's change is never replaced.
  const edited = earlier + '# Own rule\n'
  writeFileSync(file, edited)
  const refused = await run(['github'])
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /nginx-location\.conf was edited/)
  assert.equal(readFileSync(file, 'utf8'), edited)
  assert.doesNotMatch(settings(), /github/)
  rmSync(file)
  assert.equal((await run(['github'])).status, 1)
  assert.equal(readFileSync(file, 'utf8'), safe)
})

await test('published images install without a build and reach the disk before the services start', async (t) => {
  const { root, home, run, publish } = controller(t)
  const images = publish()
  const { status, stderr, trace } = await run(['install', '--origin', 'http://127.0.0.1:1'])
  assert.equal(status, 0, stderr)
  assert.doesNotMatch(trace, /^(?:build|tag|pull) /m)
  const pull = JSON.parse(readFileSync(join(root, 'pulled'), 'utf8')) as {
    services: Record<string, { image: string }>
  }
  assert.deepEqual(
    Object.fromEntries(Object.entries(pull.services).map(([name, { image }]) => [name, image])),
    images,
  )
  const saved = JSON.parse(readFileSync(join(home, 'instance.json'), 'utf8')) as {
    images: Record<string, string>
    epoch: string
    providers: { id: string }
  }
  assert.equal(saved.images.CF_APP_IMAGE, images.app)
  const steps = [
    / pull --quiet$/m,
    / up -d --wait --wait-timeout 390 postgres$/m,
    /"action":"migrate"/,
    /initdb --sync-only/,
    / up -d --wait --wait-timeout 420 postgres valkey worker mail browser$/m,
    / up -d --no-deps market$/m,
    / up -d --wait --wait-timeout 420 --no-deps app$/m,
    / up -d --wait --wait-timeout 240 --no-deps market$/m,
    / up -d --wait --wait-timeout 420 --no-deps proxy$/m,
    /"action":"code"/,
  ].map((step) => trace.search(step))
  assert.ok(!steps.includes(-1), trace)
  assert.deepEqual(
    steps,
    steps.toSorted((a, b) => a - b),
  )
  // Data can be bought as soon as the operator enters an account in the app.
  assert.match(
    trace,
    /-f caddy\.yaml -f start\.yaml -f providers\.yaml -f market-installation\.yaml up /,
  )
  const secret = readFileSync(join(home, 'secrets', 'providers-' + saved.providers.id), 'utf8')
  assert.deepEqual(JSON.parse(secret), {
    id: saved.providers.id,
    epoch: saved.epoch,
    origin: 'http://127.0.0.1:1',
    external: true,
  })
  assert.ok(existsSync(join(home, 'secrets', 'providers-key')))
  assert.equal(existsSync(join(home, 'initializing')), false)

  const refused = await run(['remove'])
  assert.equal(refused.status, 1)
  assert.doesNotMatch(refused.trace, / down /)
  const removed = await run(['remove', '--confirm'])
  assert.equal(removed.status, 0, removed.stderr)
  assert.match(removed.trace, /^compose --project-name cf[0-9a-f]{16} down --volumes /m)
  assert.equal(existsSync(home), false)
})
