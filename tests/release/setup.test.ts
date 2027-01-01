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
import { sameServices, upgradeServices } from '../../deploy/check-update.ts'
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
  const host = join(root, 'host.mjs')
  const disk = join(root, 'disk.mjs')
  writeFileSync(
    disk,
    `
    export * from 'fs'
    export const statfsSync = () => ({
      bsize: 4096,
      bavail: (process.env.ENGINE === 'full' ? 1 : process.env.ENGINE === 'disk' ? 3 : 8) * 1024 ** 2 / 4,
    })
  `,
  )
  writeFileSync(
    host,
    `
    export * from 'os'
    export const availableParallelism = () => 4
    export const loadavg = () => [1, 1, 1]
    export const freemem = () => 2 * 1024 ** 3
  `,
  )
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
    import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
    import { join } from 'node:path'
    export function spawn() { throw new Error('Unexpected spawn') }
    let recreated = false
    export function spawnSync(command, args, options) {
      const ok = (stdout = '') => ({ status: 0, stdout })
      const engine = process.env.ENGINE
      appendFileSync(join(import.meta.dirname, 'commands'), args.join(' ') + '\\n')
      if (args[0] === 'compose' && existsSync(join(import.meta.dirname, 'images/published.json'))) {
        const { computer } = JSON.parse(readFileSync(join(import.meta.dirname, 'images/published.json')))
        if (options.env.CF_COMPUTER_PACKAGE !== 'oci://' + computer.package)
          throw new Error('Missing pinned computer package')
      }
      if (engine === 'missing')
        return { status: null, error: Object.assign(new Error(), { code: 'ENOENT' }) }
      if (args[0] === 'context') return ok('unix:///mock')
      if (args[0] === 'network' && args[1] === 'ls' && args.includes('-q')) return ok('123456789abc')
      if (args[0] === 'version' && engine === 'arm') return ok('linux/arm64')
      if (args[0] === 'version') return engine === 'stopped' ? { status: 1 } : ok('linux/amd64')
      if (args[0] === 'info') return ok(engine === 'small' ? '2 4294967296' : '4 4294967296')
      const id = 'sha256:' + 'd'.repeat(64)
      const ref = 'registry.example:5000/crawlfoundry/renderer@sha256:' + 'a'.repeat(64)
      const cached = join(import.meta.dirname, 'cached')
      if (args[0] === 'pull' && args.at(-1) === ref) {
        writeFileSync(cached, '')
        return ok()
      }
      if (args[0] === 'image' && args.at(-1) === ref)
        return existsSync(cached) ? ok(id) : { status: 1 }
      if (args[0] === 'image' && args.at(-1) === id)
        return ok(JSON.stringify({
          Id: id, Os: 'linux', Architecture: 'amd64',
          Config: { Labels: {
            'org.crawlfoundry.renderer': '1',
            'org.crawlfoundry.source': (engine === 'drift' ? 'b' : 'a').repeat(64),
          } },
        }))
      if (args[0] === 'container' && args.at(-1) === 'e'.repeat(64)) {
        if (args[3].includes('.RestartCount'))
          return ok(engine === 'loop' ? 'restarting 3 starting' : 'running 0 healthy')
        return ok(id + ' healthy none private true false 1000:1000 unless-stopped')
      }
      if (args.at(-1) === 'renderer' && args.includes('-q')) return ok('e'.repeat(64))
      if (args.at(-1) === 'renderer' && args.includes('up') && engine === 'sandbox')
        return { status: 1 }
      if (args.at(-1) === 'worker' && args.includes('-q') && ['render', 'sandbox', 'loop'].includes(engine))
        return ok('f'.repeat(64))
      const pulled = join(import.meta.dirname, 'pulled')
      if (args.at(-2) === 'pull') writeFileSync(pulled, options.input)
      if (args[0] === 'image') return existsSync(pulled) ? ok('sha256:image') : { status: 1 }
      if (args.at(-1) === 'src/operator.mjs') {
        appendFileSync(join(import.meta.dirname, 'commands'), options.input + '\\n')
        if (engine === 'migration' && JSON.parse(options.input).action === 'migrate') return {status:1}
        if (engine === 'code' && JSON.parse(options.input).action === 'code') return {status:1}
        return ok(JSON.stringify({ code: 'ticket' }))
      }
      if (args[0] === 'volume') {
        const {id} = JSON.parse(readFileSync(join(import.meta.dirname,'home/instance.json'),'utf8'))
        if (args[1] === 'ls') return ok(['foreign', 'partial', 'ready-volume'].includes(engine) ? id + '_database' : '')
        if (args[1] === 'inspect') return ok((engine === 'foreign' ? 'cf0000000000000000' : id) + ' database')
        if (args[1] === 'rm') recreated = true
      }
      if (args.includes('up') && args.at(-1) === 'postgres' && engine === 'slow')
        return { status:null, error:Object.assign(new Error(),{code:'ETIMEDOUT'}) }
      if (args.includes('template1')) {
        if (engine === 'unreachable') return {status:1}
        if (engine === 'data') return ok('unknown')
        if (engine === 'other-mount') return ok('empty')
        return ok(engine === 'partial' && !recreated ? 'empty' : 'ready')
      }
      if (args.includes('ps') && args.at(-1) === 'postgres') return ok('a'.repeat(64))
      if (args[0] === 'container' && args[3]?.includes('.Mounts')) {
        const {id} = JSON.parse(readFileSync(join(import.meta.dirname,'home/instance.json'),'utf8'))
        return ok(engine === 'other-mount' ? 'other_database' : id + '_database')
      }
      if (args.at(-1).includes('--sync-only')) return ok('t\\non')
      if (args.includes('--services')) return ok('app\\npostgres\\nworker')
      if (args.at(-1) === 'browser' && args.includes('-q')) return ok('b'.repeat(64))
      // running: the app is up. refused: the GitHub service does not start.
      if (args.at(-1) === 'app' && args.includes('-q') && engine !== 'ready') return ok('c'.repeat(64))
      if (engine === 'refused' && args.at(-1) === 'github' && args.includes('up')) return { status: 1 }
      if (engine === 'blocked' && args.at(-1) === 'suggestions') return { status: 1 }
      return ok()
    }
  `,
  )
  packageInstaller(root, {
    'node:child_process': mock,
    'node:os': host,
    'node:fs': disk,
    'node:fs/promises': 'fs/promises',
  })
  const home = join(root, 'home')
  async function run(args: string[], engine = 'ready', image?: string) {
    writeFileSync(trace, '')
    const { status, stderr, stdout } = await runInstaller(
      join(root, 'cf.mjs'),
      [...args, '--home', home],
      {
        env: { ...process.env, ENGINE: engine, ...(image && { CRAWLFOUNDRY_IMAGE: image }) },
      },
    )
    return { status, stderr, stdout, trace: readFileSync(trace, 'utf8') }
  }
  function installed(
    patch: {
      mode?: 'caddy' | 'nginx'
      origin?: string
      preview?: { origin: string; organization: string; slot: number; directory: string }
    } = {},
  ) {
    mkdirSync(join(home, 'secrets'), { recursive: true, mode: 0o700 })
    for (const name of ['compose.yaml', 'caddy.yaml', 'nginx.yaml', 'site-crawl.yaml', 'preview.yaml'])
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
  function publish(renderer?: string) {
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
      JSON.stringify({
        platforms: ['linux/amd64', 'linux/arm64'],
        images,
        computer: {
          image: 'registry.example:5000/crawlfoundry/computer@sha256:' + hash,
          package: 'registry.example:5000/crawlfoundry/computer-package@sha256:' + hash,
          source: hash,
        },
        ...(renderer && { renderer, rendererSource: hash }),
      }),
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

await test('installer help distinguishes Docker volumes from directories and explains stdin', async (t) => {
  const { run } = controller(t)
  const local = await run(['--help'])
  assert.equal(local.status, 0)
  assert.match(local.stdout, /resume --home NEW_DIR \(--from OLD_DIR/)
  const image = await run(['--help'], 'ready', 'installer')
  assert.equal(image.status, 0)
  assert.doesNotMatch(image.stdout, /--home\b/)
  assert.match(image.stdout, /restore --name NEW_NAME --archive FILE/)
  assert.match(image.stdout, /resume --name NEW_NAME \(--from OLD_NAME/)
  assert.match(image.stdout, /reset \[--name NAME\] --email EMAIL < password-file/)
  assert.match(image.stdout, /-i to docker run/)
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

await test('website crawls publish only an explicit contact and only replace the fetch service', async (t) => {
  const { home, run, installed } = controller(t)
  installed({ origin: 'http://127.0.0.1:1' })
  const settings = () => readFileSync(join(home, 'instance.json'), 'utf8')
  const before = settings()
  assert.doesNotMatch(before, /siteCrawl/)
  const stopped = await run(['stop'])
  assert.equal(stopped.status, 0, stopped.stderr)
  assert.doesNotMatch(stopped.trace, /site-crawl\.yaml/)
  for (const args of [
    [],
    ['--contact', 'crawler@site.example', '--disable'],
    ['--contact', 'crawler@site.example', '--enable'],
    ['--enable', '--disable'],
  ]) {
    const refused = await run(['crawler', ...args])
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /exactly one of --enable, --contact EMAIL or --disable/)
  }
  assert.equal((await run(['crawler', '--contact', 'no address'])).status, 1)
  assert.equal((await run(['crawler', '--contact', ''])).status, 1)
  assert.equal((await run(['stop', '--enable'])).status, 1)
  assert.equal(settings(), before)
  const enabled = await run(['crawler', '--contact', 'crawler@site.example'])
  assert.equal(enabled.status, 0, enabled.stderr)
  assert.match(readFileSync(join(home, '.env'), 'utf8'), /^CF_CRAWL_CONTACT=crawler@site\.example$/m)
  const started = enabled.trace.split('\n').filter((line) => line.includes(' up -d '))
  assert.equal(started.length, 1)
  assert.match(started[0]!, /-f site-crawl\.yaml .* --no-deps browser$/)
  const anonymous = await run(['crawler', '--enable'])
  assert.equal(anonymous.status, 0, anonymous.stderr)
  assert.match(settings(), /"siteCrawl": \{\}/)
  assert.doesNotMatch(readFileSync(join(home, '.env'), 'utf8'), /CF_CRAWL_CONTACT/)
  assert.equal((await run(['crawler', '--contact', 'crawler@site.example'])).status, 0)
  const disabled = await run(['crawler', '--disable'])
  assert.equal(disabled.status, 0, disabled.stderr)
  assert.doesNotMatch(readFileSync(join(home, '.env'), 'utf8'), /CF_CRAWL_CONTACT/)
  assert.doesNotMatch(settings(), /siteCrawl/)
  assert.doesNotMatch(disabled.trace, /site-crawl\.yaml .* up -d /)
  const restart = await run(['start'])
  assert.equal(restart.status, 0, restart.stderr)
  assert.doesNotMatch(restart.trace, /site-crawl\.yaml/)
  assert.doesNotMatch(restart.trace, /suggestions\.yaml/)
  const again = await run(['crawler', '--enable'], 'ready', 'sha256:' + hash)
  assert.equal(again.status, 0, again.stderr)
  assert.match(again.trace, /-f site-crawl\.yaml .* --no-deps browser$/m)
  assert.match(settings(), /"siteCrawl": \{\}/)
  assert.doesNotMatch(readFileSync(join(home, '.env'), 'utf8'), /CF_CRAWL_CONTACT/)
  for (const command of ['site', 'approve-https-lab', 'approve-public-https']) {
    const refused = await run([command])
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /crawler --disable/)
    assert.doesNotMatch(refused.trace, /src\/operator\.mjs| up -d /)
  }
})

await test('disable and start ignore a changed crawl file but enabling still requires review', async (t) => {
  const { home, run, installed } = controller(t)
  installed({ origin: 'http://127.0.0.1:1' })
  assert.equal((await run(['crawler', '--contact', 'crawl@site.example'])).status, 0)
  const path = join(home, 'site-crawl.yaml')
  const edited = 'services: [invalid'
  writeFileSync(path, edited)
  const disabled = await run(['crawler', '--disable'])
  assert.equal(disabled.status, 0, disabled.stderr)
  assert.doesNotMatch(disabled.trace, /site-crawl\.yaml/)
  assert.match(disabled.trace, /--no-deps browser$/m)
  assert.doesNotMatch(readFileSync(join(home, '.env'), 'utf8'), /CF_CRAWL_CONTACT/)
  const started = await run(['start'])
  assert.equal(started.status, 0, started.stderr)
  assert.doesNotMatch(started.trace, /site-crawl\.yaml/)
  const refused = await run(['crawler', '--enable'])
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /Review changed service definitions/)
  assert.equal(readFileSync(path, 'utf8'), edited)
})

await test('remove only the isolated preview before enabling website crawls again', async (t) => {
  const { home, run, installed } = controller(t)
  installed({
    preview: {
      origin: 'http://preview.test',
      organization: randomUUID(),
      slot: 1,
      directory: '/public-html',
    },
  })
  const refused = await run(['crawler', '--enable'])
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /site --disable/)
  const mixed = await run(['site', '--disable', '--origin', 'http://other.test'])
  assert.equal(mixed.status, 1)
  assert.doesNotMatch(mixed.trace, / rm /)
  const removed = await run(['site', '--disable'])
  assert.equal(removed.status, 0, removed.stderr)
  assert.match(removed.trace, /-f preview\.yaml rm --stop --force browser preview-site preview-dns$/m)
  assert.match(removed.trace, /network rm 123456789abc$/m)
  assert.doesNotMatch(removed.trace, /--volumes| down |site-crawl\.yaml|src\/operator\.mjs/)
  assert.doesNotMatch(readFileSync(join(home, 'instance.json'), 'utf8'), /preview|siteCrawl/)
  assert.doesNotMatch(readFileSync(join(home, '.env'), 'utf8'), /CF_PREVIEW_/)
  const enabled = await run(['crawler', '--enable'])
  assert.equal(enabled.status, 0, enabled.stderr)
  assert.match(enabled.trace, /-f site-crawl\.yaml .* --no-deps browser$/m)
  assert.doesNotMatch(enabled.trace, /preview\.yaml/)
})

await test('schema 641 service files upgrade together and restart with the isolated agent profile', async (t) => {
  const { home, root, run, publish } = controller(t)
  publish()
  for (const args of [
    ['install', '--origin', 'http://127.0.0.1:1'],
    ['crawler', '--contact', 'crawl@site.example'],
    ['agent-isolate', '--confirm'],
  ]) {
    const result = await run(args)
    assert.equal(result.status, 0, result.stderr)
  }
  const templates = join(root, 'templates')
  const services = {
    home,
    mode: 'caddy',
    agentKeyMode: 'isolated',
    siteCrawl: { contact: 'crawl@site.example' },
  } as const
  const template = (name: string) => readFileSync(join(templates, name), 'utf8')
  const compose = template('compose.yaml')
  const agent = template('agent.yaml')
  const crawl = template('site-crawl.yaml')
  const previous = compose
    .replaceAll('\r\n', '\n')
    .replace(/^ +CF_COMPUTER_.*\n/gm, '')
    .replace('      CF_JAVASCRIPT_STATE: ${CF_JAVASCRIPT_STATE:-missing}\n', '')
    .replace(/ {2}backup:\n[\s\S]*?(?= {2}valkey:\n)/, '')
    .replace(/^ {2}backup-(key|password|profile): .*\n/gm, '')
    .replace('  backups:\n  backup-check:\n', '')
    // The page fetcher had half the memory up to 0.0.6.
    .replace('    mem_limit: 512m\n    volumes: [bridge:', '    mem_limit: 256m\n    volumes: [bridge:')
  const single = agent
    .replaceAll('\r\n', '\n')
    .replace(/^ +CF_COMPUTER_.*\n/gm, '')
    .replace('      CF_AGENT_SLOTS: ${CF_AGENT_SLOTS:-2}\n', '')
  const isolated = single
    .replace(/^ {4}volumes: \[agent-catalog:.*\]\n/gm, '')
    .replace('volumes:\n  agent-catalog:\n', '')
  const files = [
    ['compose.yaml', previous, compose],
    ['agent.yaml', isolated, agent],
    ['site-crawl.yaml', crawl.replace('${CF_CRAWL_CONTACT:-}', '${CF_CRAWL_CONTACT:?}'), crawl],
  ] as const
  for (const [file, old, current] of files) {
    assert.notEqual(old, current)
    writeFileSync(join(home, file), old)
  }
  assert.equal(sameServices(services, templates), true)
  // 0.0.6 shipped the agent service without a setting for its slots.
  assert.notEqual(single, isolated)
  writeFileSync(join(home, 'agent.yaml'), single)
  assert.equal(sameServices(services, templates), true)
  writeFileSync(join(home, 'agent.yaml'), isolated)
  for (const [file, old] of files) {
    writeFileSync(join(home, file), old + ' ')
    assert.equal(sameServices(services, templates), false)
    assert.throws(() => upgradeServices(services, templates), /changed service definitions/)
    assert.equal(readFileSync(join(home, file), 'utf8'), old + ' ')
    writeFileSync(join(home, file), old)
  }
  for (const [file, old] of files) assert.equal(readFileSync(join(home, file), 'utf8'), old)
  upgradeServices(services, templates)
  for (const [file, , current] of files) assert.equal(readFileSync(join(home, file), 'utf8'), current)
  assert.equal(sameServices(services, templates), true)
  const restart = await run(['start'])
  assert.equal(restart.status, 0, restart.stderr)
  assert.match(restart.trace, /-f site-crawl\.yaml -f agent\.yaml up /)
  assert.doesNotMatch(restart.trace, /volume rm|--profile agent up/)
})

await test('install only replaces its own incomplete volume before the first migration', async (t) => {
  const { home, run, publish } = controller(t)
  publish()
  const args = ['install', '--origin', 'http://127.0.0.1:1']
  for (const kind of ['slow', 'unreachable', 'data', 'foreign', 'other-mount']) {
    const failure = await run(args, kind)
    assert.equal(failure.status, 1, kind)
    assert.match(failure.stderr, /new directory/)
    assert.doesNotMatch(failure.trace, /^(?:volume rm|stop |rm )|"action":"migrate"/m)
    if (kind === 'foreign') assert.doesNotMatch(failure.trace, / up .* postgres/)
  }
  const recovered = await run(args, 'partial')
  assert.equal(recovered.status, 0, recovered.stderr)
  assert.equal(recovered.trace.match(/^volume rm cf[a-f0-9]{16}_database$/gm)?.length, 1)
  assert.equal(recovered.trace.match(/--wait-timeout 390 postgres/g)?.length, 2)
  assert.equal(existsSync(join(home, 'database-pending')), false)
})

await test('install keeps a ready database when resuming before the first migration', async (t) => {
  const { home, run, publish } = controller(t)
  publish()
  const args = ['install', '--origin', 'http://127.0.0.1:1']
  const interrupted = await run(args, 'slow')
  assert.equal(interrupted.status, 1)
  assert.ok(existsSync(join(home, 'database-pending')))
  const resumed = await run(args, 'ready-volume')
  assert.equal(resumed.status, 0, resumed.stderr)
  assert.match(resumed.trace, /^volume inspect .*_database$/m)
  assert.match(resumed.trace, /"action":"migrate"/)
  assert.doesNotMatch(resumed.trace, /^(?:volume rm|stop |rm )/m)
  assert.equal(existsSync(join(home, 'database-pending')), false)
})

await test('a migration attempt permanently closes automatic volume recovery', async (t) => {
  const { home, run, publish } = controller(t)
  publish()
  const args = ['install', '--origin', 'http://127.0.0.1:1']
  const interrupted = await run(args, 'migration')
  assert.equal(interrupted.status, 1)
  assert.match(interrupted.trace, /"action":"migrate"/)
  assert.ok(existsSync(join(home, 'initializing')))
  assert.equal(existsSync(join(home, 'database-pending')), false)
  const missing = await run(args, 'partial')
  assert.equal(missing.status, 1)
  assert.doesNotMatch(missing.trace, /volume rm|"action":"migrate"/)
  const intact = await run(args)
  assert.equal(intact.status, 0, intact.stderr)
  assert.doesNotMatch(intact.trace, /volume rm/)
})

await test('low disk space stops a fresh install before download or provisioning', async (t) => {
  const { home, run, publish } = controller(t)
  publish()
  const result = await run(['install', '--origin', 'http://127.0.0.1:1'], 'full', 'installer')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /At least 2 GiB/)
  assert.doesNotMatch(result.trace, / pull | up |"action":"migrate"/)
  assert.equal(existsSync(home), false)
})

await test('install resumes the same instance after startup but before setup code delivery', async (t) => {
  const { home, run, publish } = controller(t)
  publish()
  const args = ['install', '--origin', 'http://127.0.0.1:1']
  const interrupted = await run(args, 'code', 'installer')
  assert.equal(interrupted.status, 1)
  assert.match(interrupted.trace, /"action":"migrate"[\s\S]*--no-deps proxy\n[\s\S]*"action":"code"/)
  const config = join(home, 'instance.json')
  const before = readFileSync(config, 'utf8')
  const wrong = await run([...args, '--upstream', '3112'], 'ready', 'installer')
  assert.equal(wrong.status, 1)
  assert.match(wrong.stderr, /same package and settings/)
  assert.doesNotMatch(wrong.trace, /volume rm|"action":"migrate"/)
  const resumed = await run(args, 'ready', 'installer')
  assert.equal(resumed.status, 0, resumed.stderr)
  assert.match(resumed.stdout, /one-time setup code/)
  assert.doesNotMatch(resumed.trace, /volume rm| down /)
  assert.equal(readFileSync(config, 'utf8'), before)
  assert.equal(existsSync(join(home, 'initializing')), false)
})

await test('an offline install with cached images keeps website crawls and suggestions off', async (t) => {
  const { root, home, run, publish } = controller(t)
  publish()
  writeFileSync(join(root, 'pulled'), 'cached')
  const result = await run(['install', '--offline', '--origin', 'http://127.0.0.1:1'])
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(result.trace, /site-crawl\.yaml| pull /)
  assert.doesNotMatch(result.trace, /suggestions\.yaml/)
  assert.doesNotMatch(readFileSync(join(home, '.env'), 'utf8'), /CF_SUGGESTION_SOURCE/)
  assert.doesNotMatch(readFileSync(join(home, 'instance.json'), 'utf8'), /siteCrawl/)
})

await test('a failed suggestions service leaves the app running and the saved choice intact', async (t) => {
  const { home, run, publish } = controller(t)
  publish()
  const result = await run(['install', '--origin', 'http://127.0.0.1:1'], 'blocked')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.trace, /--no-deps suggestions$/m)
  assert.match(result.stderr, /Optional services unavailable: suggestions/)
  const app = result.trace.split('\n').find((line) => line.endsWith('--no-deps app'))
  assert.ok(app)
  assert.doesNotMatch(app, /suggestions\.yaml/)
  assert.match(readFileSync(join(home, '.env'), 'utf8'), /CF_SUGGESTION_SOURCE=google-web/)
  const retry = await run(['start'])
  assert.equal(retry.status, 0, retry.stderr)
  assert.match(retry.trace, /suggestions\.yaml .*--no-deps app$/m)
  const off = await run(['autocomplete', '--disable'])
  assert.equal(off.status, 0, off.stderr)
  const restart = await run(['start'])
  assert.equal(restart.status, 0, restart.stderr)
  assert.doesNotMatch(restart.trace, /suggestions\.yaml/)
  assert.doesNotMatch(readFileSync(join(home, '.env'), 'utf8'), /CF_SUGGESTION_SOURCE/)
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

await test('a pinned renderer starts only on a suitable host and can be disabled persistently', async (t) => {
  const ref = 'registry.example:5000/crawlfoundry/renderer@sha256:' + hash
  for (const engine of ['render', 'small', 'arm', 'sandbox', 'loop']) {
    const { home, run, publish } = controller(t)
    publish(engine === 'arm' ? undefined : ref)
    const result = await run(['install', '--origin', 'http://127.0.0.1:1'], engine)
    assert.equal(result.status, 0, result.stderr)
    const saved = () => readFileSync(join(home, 'instance.json'), 'utf8')
    const starts = result.trace.match(/--no-deps renderer$/gm) ?? []
    if (engine === 'small' || engine === 'arm') {
      const expected = engine === 'arm' ? /"rendererState": "platform"/ : /"rendererState": "cpu"/
      assert.match(saved(), expected)
      if (engine === 'arm') assert.match(result.stdout, /unavailable on this host/)
      assert.doesNotMatch(result.trace, /renderer@|renderer\.yaml/)
      continue
    }
    assert.ok(result.trace.includes('pull --platform linux/amd64 ' + ref))
    assert.equal(starts.length, engine === 'sandbox' ? 3 : 1)
    assert.match(result.stderr, /about 500 MB/)
    if (engine === 'sandbox' || engine === 'loop') {
      assert.match(result.trace, /stop --timeout 45 renderer$/m)
      if (engine === 'loop') assert.match(result.trace, /\.RestartCount/)
      assert.match(saved(), /"rendererState": "sandbox"/)
      assert.doesNotMatch(saved(), /"renderer":/)
      const restart = await run(['start'], 'render')
      assert.equal(restart.status, 0, restart.stderr)
      assert.match(restart.trace, /--no-deps renderer$/m)
      assert.doesNotMatch(restart.trace, /^pull /m)
      assert.match(saved(), /"rendererState": "auto"/)
    } else {
      assert.match(saved(), /"renderer": "sha256:d{64}"/)
      assert.match(saved(), /"rendererState": "auto"/)
      const disabled = await run(['renderer', '--disable'], engine)
      assert.equal(disabled.status, 0, disabled.stderr)
      assert.match(saved(), /"rendererState": "off"/)
      const restart = await run(['start'], engine)
      assert.equal(restart.status, 0, restart.stderr)
      assert.doesNotMatch(restart.trace, /renderer\.yaml|renderer@/)
      assert.doesNotMatch(saved(), /"renderer":/)
    }
  }
})

await test('disk pressure and unverified renderer images leave the base installation running', async (t) => {
  for (const engine of ['disk', 'drift', 'foreign-renderer']) {
    const { root, home, run, publish } = controller(t)
    const publisher = engine === 'foreign-renderer' ? 'other.example' : 'registry.example:5000'
    publish(publisher + '/crawlfoundry/renderer@sha256:' + hash)
    const result = await run(['install', '--origin', 'http://127.0.0.1:1'], engine)
    assert.equal(result.status, 0, result.stderr)
    assert.doesNotMatch(readFileSync(join(root, 'pulled'), 'utf8'), /renderer/)
    assert.doesNotMatch(result.trace, /renderer\.yaml|volume rm/)
    if (engine !== 'drift') assert.doesNotMatch(result.trace, /^pull /m)
    if (engine === 'disk') assert.match(result.stdout, /4 GiB of free disk space/)
    if (engine === 'drift') assert.match(result.stdout, /not yet available/)
    assert.doesNotMatch(readFileSync(join(home, 'instance.json'), 'utf8'), /"renderer":/)
  }
})

await test('a local image survives failed starts without a published renderer', async (t) => {
  const { home, run, publish } = controller(t)
  publish()
  const result = await run(['install', '--origin', 'http://127.0.0.1:1'], 'render')
  assert.equal(result.status, 0, result.stderr)
  const id = 'sha256:' + 'd'.repeat(64)
  const selected = await run(['renderer', '--image', id], 'loop')
  assert.equal(selected.status, 0, selected.stderr)
  const saved = () => readFileSync(join(home, 'instance.json'), 'utf8')
  assert.match(saved(), /"rendererLocal": "sha256:d{64}"/)
  const restart = await run(['start'], 'render')
  assert.equal(restart.status, 0, restart.stderr)
  assert.doesNotMatch(restart.trace, /^pull |renderer@/m)
  assert.match(saved(), /"renderer": "sha256:d{64}"/)
  assert.doesNotMatch(saved(), /"rendererLocal"|"rendererState"/)
})

await test('a missing offline renderer never triggers a download', async (t) => {
  const { root, home, run, publish } = controller(t)
  publish('registry.example:5000/crawlfoundry/renderer@sha256:' + hash)
  writeFileSync(join(root, 'pulled'), '')
  const result = await run(['install', '--offline', '--origin', 'http://127.0.0.1:1'], 'render')
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(result.trace, /^pull | pull --quiet|renderer\.yaml/m)
  assert.match(readFileSync(join(home, 'instance.json'), 'utf8'), /"rendererState": "missing"/)
  const disabled = await run(['renderer', '--disable'], 'render')
  assert.equal(disabled.status, 0, disabled.stderr)
  assert.match(readFileSync(join(home, 'instance.json'), 'utf8'), /"rendererState": "off"/)
})

await test('published images install without a build and reach the disk before the services start', async (t) => {
  const { root, home, run, publish } = controller(t)
  const images = publish()
  const { status, stderr, stdout, trace } = await run(['install', '--origin', 'http://127.0.0.1:1'])
  assert.match(stdout, /JavaScript rendering: not yet available/)
  assert.doesNotMatch(trace, /renderer\.yaml|renderer@/)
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
    providers: { id: string; suggestions: boolean; direct: string }
    siteCrawl?: object
  }
  assert.equal(saved.images.CF_APP_IMAGE, images.app)
  assert.deepEqual(saved.siteCrawl, {})
  assert.equal(saved.providers.suggestions, true)
  assert.equal(saved.providers.direct, 'google-web')
  assert.ok(existsSync(join(home, 'suggestions.yaml')))
  assert.ok(existsSync(join(home, 'secrets', 'suggestions-' + saved.providers.id)))
  assert.doesNotMatch(readFileSync(join(home, '.env'), 'utf8'), /CF_CRAWL_CONTACT/)
  const steps = [
    / pull --quiet$/m,
    / up -d --wait --wait-timeout 390 postgres$/m,
    /"action":"migrate"/,
    /initdb --sync-only/,
    / up -d --wait --wait-timeout 420 postgres valkey worker mail browser$/m,
    / up -d --wait --wait-timeout 240 --no-deps suggestions$/m,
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
    /-f caddy\.yaml -f start\.yaml -f providers\.yaml -f market-installation\.yaml -f suggestions\.yaml -f site-crawl\.yaml up /,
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
