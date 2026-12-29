import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join, relative } from 'node:path'
import { test, type TestContext } from 'node:test'

// The real start script in a small repository. The packager and the controller only write down
// what the real ones would, tests/fast/source-build.test.ts covers their rules.
const controller = String.raw`import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const read = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined)
const [action, , home, , value] = process.argv.slice(2)
const { images, commit } = read(join(import.meta.dirname, 'images/release.json'))
const { replaces, ...source } = read(join(import.meta.dirname, 'source.json')) ?? {}
const stored = (name) => read(join(home, name))
const write = (name, data) => writeFileSync(join(home, name), JSON.stringify(data))
const tags = Object.fromEntries(
  Object.entries(images).map(([name, sum]) => [
    'CF_' + name.toUpperCase() + '_IMAGE',
    'crawlfoundry.local/' + name + ':' + sum.slice(0, 20),
  ]),
)
appendFileSync('log', action + ' ' + commit + '\n')
if (action === 'install') {
  mkdirSync(home, { recursive: true })
  const id = 'cf' + createHash('sha256').update(home).digest('hex').slice(0, 16)
  write('instance.json', { id, origin: value, images: tags })
}
if (action === 'update') {
  if (existsSync('refuse')) process.exit(1)
  const before = stored('instance.json')
  const after = { ...before, images: tags }
  const builds = { from: stored('source.json'), to: source }
  if (!stored('update.json')) write('update.json', { path: value, before, after, builds })
  if (existsSync('interrupt')) process.exit(1)
  mkdirSync(dirname(value), { recursive: true })
  writeFileSync(value, 'backup')
  write('instance.json', after)
}
if (action !== 'start' && source.build) write('source.json', source)
if (action === 'update') rmSync(join(home, 'update.json'))
if (action === 'update' && existsSync('late')) process.exit(1)
`
const packager = String.raw`import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { checkout, replacement } from '../deploy/source-state.ts'
const [mode, home] = process.argv.slice(2)
const dist = mode ? '.build/package' : 'dist'
const state = checkout(process.cwd())
appendFileSync('log', 'package ' + (mode ?? '') + '\n')
const source = { build: randomUUID(), ...state, ...(home && { replaces: replacement(process.cwd(), home) }) }
rmSync(dist, { recursive: true, force: true })
mkdirSync(dist + '/images', { recursive: true })
mkdirSync(dist + '/templates')
const { commit } = state
const images = { app: commit, worker: commit, browser: commit }
writeFileSync(dist + '/images/release.json', JSON.stringify({ commit, images }))
writeFileSync(dist + '/cf.mjs', ${JSON.stringify(controller)})
if (mode) writeFileSync(dist + '/source.json', JSON.stringify(source))
`

// Stand-ins for Docker and corepack. Windows starts only a real program without a shell, so a copy
// of Node.js takes the place of Docker there and reads its first argument as the file version.js.
const tools = realpathSync(mkdtempSync(join(tmpdir(), 'cf-source-tools-')))
// A hook of the file would run after its first test already.
process.once('exit', () => {
  rmSync(tools, { recursive: true, maxRetries: 3 })
})
const windows = process.platform === 'win32'
writeFileSync(
  join(tools, 'corepack.mjs'),
  `import { appendFileSync, existsSync } from 'node:fs'
appendFileSync('log', process.argv.slice(2).join(' ') + '\\n')
while (existsSync('hold')) await new Promise((done) => setTimeout(done, 20))
`,
)
if (windows) {
  copyFileSync(process.execPath, join(tools, 'docker.exe'))
  writeFileSync(join(tools, 'corepack.cmd'), `@"${process.execPath}" "%~dp0corepack.mjs" %*\r\n`)
} else {
  writeFileSync(join(tools, 'docker'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 })
  writeFileSync(
    join(tools, 'corepack'),
    `#!/bin/sh\nexec "${process.execPath}" "${tools}/corepack.mjs" "$@"\n`,
    { mode: 0o755 },
  )
}
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH'),
)
// The cache of the test runner has a relative path and would count as a change here.
delete environment.NODE_COMPILE_CACHE
delete environment.DOCKER_HOST
environment.PATH = tools + delimiter + String(process.env.PATH)

type Source = { build: string; commit: string }
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Source

function checkoutOf(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cf-source-start-')))
  t.after(() => {
    rmSync(root, { recursive: true, maxRetries: 3 })
  })
  for (const folder of ['deploy/templates', 'tools', 'apps/external-agent/src'])
    mkdirSync(join(root, folder), { recursive: true })
  for (const file of [
    'deploy/start.mjs',
    'deploy/source-state.ts',
    'deploy/local-engine.ts',
    'deploy/hash.ts',
    'apps/external-agent/src/local-lock.ts',
  ])
    copyFileSync(file, join(root, file))
  const pin = { image: 'image', manifest: 'sha256:0' }
  writeFileSync(
    join(root, 'deploy/templates/images.json'),
    JSON.stringify({ node: pin, postgres: pin, valkey: pin, caddy: pin }),
  )
  writeFileSync(join(root, 'package.json'), '{"type":"module"}')
  // On both platforms the Docker double runs node <subcommand>.js.
  for (const command of ['context', 'compose', 'version', 'pull']) {
    writeFileSync(
      join(root, command + '.js'),
      `import { appendFileSync, existsSync } from 'node:fs'
const command = '${command}'
appendFileSync('docker-calls', command + '\\n')
if (command === 'context') console.log(existsSync('remote') ? 'ssh://remote.example' : 'unix:///var/run/docker.sock')
if (command === 'version') console.log('linux/amd64')
if (command === 'compose') process.exit(existsSync('no-compose') ? 1 : 0)
`,
    )
  }
  const dockerLog = join(root, 'docker-calls')
  const dockerCalls = () => readFileSync(dockerLog, 'utf8').split('\n').filter(Boolean)
  writeFileSync(join(root, 'tools/package.mjs'), packager)
  const switches = ['refuse', 'interrupt', 'late', 'hold', 'remote', 'no-compose']
  writeFileSync(
    join(root, '.gitignore'),
    ['dist/', '.build/', '.local/', 'log', 'docker-calls', ...switches].join('\n'),
  )
  const names = new Map<string, string>()
  const git = (...args: string[]) => {
    const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@test.example']
    const settings = [...identity, '-c', 'core.autocrlf=false']
    const result = spawnSync('git', [...settings, ...args], { cwd: root, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  // Every commit is known by its note below.
  const commit = (note: string) => {
    writeFileSync(join(root, 'note'), note)
    git('add', '-A')
    git('commit', '-qm', note)
    names.set(git('rev-parse', 'HEAD'), note)
  }
  const at = (note: string) => {
    git('checkout', '-q', [...names].find(([, name]) => name === note)?.[0] ?? '')
  }
  git('init', '-q', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  commit('first')
  const log = join(root, 'log')
  const lines = () =>
    [...names]
      .reduce((text, [id, note]) => text.replaceAll(id, note), readFileSync(log, 'utf8'))
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  async function run(script: string, args: string[], status = 0) {
    const child = spawn(process.execPath, [join(root, script), ...args], {
      cwd: root,
      env: { ...environment, ...env },
    })
    let out = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => (out += String(part)))
    const code = await new Promise((done) => child.once('close', done))
    assert.equal(code, status, out)
    return out
  }
  async function start(args: string[] = [], status = 0) {
    writeFileSync(log, '')
    writeFileSync(dockerLog, '')
    const out = await run('deploy/start.mjs', ['--no-browser', ...args], status)
    return { out, log: lines() }
  }
  const home = (name: string) => join(root, '.local', name)
  // The port must be free until the installation begins to answer.
  async function answering(name: string, installing: (port: number) => Promise<unknown>) {
    const server = createServer((_, answer) => answer.writeHead(204).end())
    t.after(() => server.close())
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const { port } = server.address() as AddressInfo
    await new Promise((done) => server.close(done))
    let ended = false
    const waiting = installing(port).finally(() => (ended = true))
    waiting.catch(() => undefined)
    while (!ended && !existsSync(join(home(name), 'instance.json')))
      await new Promise((done) => setTimeout(done, 20))
    await new Promise<void>((done) => server.listen(port, '127.0.0.1', done))
    await waiting
  }
  async function install(name = 'crawlfoundry') {
    await answering(name, (port) => start(['--port', String(port), '--home', home(name)]))
    return lines()
  }
  // The way before packages recorded their build.
  async function installPlain(name = 'crawlfoundry') {
    await run('tools/package.mjs', [])
    await answering(name, (port) =>
      run('dist/cf.mjs', [
        'install',
        '--home',
        home(name),
        '--origin',
        'http://127.0.0.1:' + String(port),
      ]),
    )
  }
  const set = (name: (typeof switches)[number], on = true) => {
    if (on) writeFileSync(join(root, name), '')
    else rmSync(join(root, name))
  }
  const built = (folder: string) => {
    const { commit } = json(join(root, folder, 'images/release.json'))
    return names.get(commit)
  }
  const store = () =>
    readdirSync(join(root, '.build/packages')).map((name) => built(join('.build/packages', name)))
  const named = (out: string) => {
    const folder = /Its package: (.+)/.exec(out)?.[1]?.trim()
    return folder && built(relative(root, folder))
  }
  return {
    root,
    git,
    commit,
    at,
    start,
    install,
    installPlain,
    home,
    set,
    built,
    store,
    named,
    lines,
    dockerCalls,
  }
}
const building = (option: string) => [
  'pnpm install --frozen-lockfile',
  'pnpm build',
  'package ' + option,
]

await test('check and startup refuse remote engines and missing Compose before any download', async (t) => {
  const absent = checkoutOf(t, { DOCKER_HOST: 'ssh://remote.example' })
  for (const command of [['--check'], []]) {
    const { out, log } = await absent.start(command, 1)
    assert.match(out, /local Docker engine/)
    assert.deepEqual(log, [])
    assert.deepEqual(absent.dockerCalls(), [])
  }
  const i = checkoutOf(t)
  i.set('remote')
  for (const command of [['--check'], ['--update']]) {
    const { out, log } = await i.start(command, 1)
    assert.match(out, /local Docker context/)
    assert.deepEqual(log, [])
    assert.deepEqual(i.dockerCalls(), ['context'])
  }
  i.set('remote', false)
  i.set('no-compose')
  for (const command of [['--check'], []]) {
    const { out, log } = await i.start(command, 1)
    assert.match(out, /Docker Compose is missing/)
    assert.deepEqual(log, [])
    assert.ok(!i.dockerCalls().includes('pull'))
  }
  i.set('no-compose', false)
  assert.match((await i.start(['--check'])).out, /local Docker engine.*ready/)
  assert.deepEqual(i.dockerCalls().sort(), ['compose', 'context', 'version'])
})

await test('building a source package alone never contacts Docker', async (t) => {
  const i = checkoutOf(t, { DOCKER_HOST: 'ssh://remote.example' })
  assert.deepEqual((await i.start(['--build'])).log, building('--source'))
  assert.deepEqual(i.dockerCalls(), [])
})

await test('a package-only build fails if dist still contains the previous package', async (t) => {
  const i = checkoutOf(t)
  await i.start(['--build'])
  // The edited copy cannot move back to the occupied slot of the original build.
  writeFileSync(join(i.root, 'dist/cf.mjs'), controller + '\n// local change\n')
  i.commit('second')
  const { out } = await i.start(['--build'], 1)
  assert.match(out, /in place of dist\/cf\.mjs/)
  assert.equal(i.built('dist'), 'first')
  assert.ok(i.store().includes('second'))
})

await test('git pull and one command move an installation from source to the new commit', async (t) => {
  const i = checkoutOf(t)
  assert.deepEqual(await i.install(), [...building('--source'), 'install first'])
  assert.deepEqual((await i.start()).log, ['start first'])
  i.commit('second')
  // A plain start never exchanges the running version, but says how.
  const plain = await i.start()
  assert.deepEqual(plain.log, ['start first'])
  assert.match(plain.out, /node deploy\/start\.mjs --update/)
  const { log, out } = await i.start(['--update'])
  assert.deepEqual(log, [...building('--update'), 'update second'])
  assert.match(out, /\.local[/\\]backups[/\\]cf[0-9a-f]{16}-\d+\.cfb/)
  assert.equal(i.named(out), 'first')
  assert.equal(i.built('dist'), 'second')
  const again = await i.start(['--update'])
  assert.deepEqual(again.log, ['start second'])
  assert.match(again.out, /already runs commit/)

  // An older source is refused before anything is built.
  i.at('first')
  const older = await i.start(['--update'], 1)
  assert.deepEqual(older.log, [])
  assert.match(older.out, /older or separate source/)
  assert.equal(existsSync(join(i.home('crawlfoundry'), 'update.json')), false)
})

await test('after the way back every backup still names the package that wrote its data', async (t) => {
  const i = checkoutOf(t)
  await i.install()
  const files = ['instance.json', 'source.json'].map((name) => join(i.home('crawlfoundry'), name))
  const before = files.map((file) => readFileSync(file))
  i.commit('second')
  await i.start(['--update'])
  for (const [index, file] of files.entries()) writeFileSync(file, before[index] ?? '')
  assert.deepEqual((await i.start()).log, ['start first'])
  assert.equal(i.built('dist'), 'first')
  i.commit('third')
  const { log, out } = await i.start(['--update'])
  assert.deepEqual(log.slice(-1), ['update third'])
  assert.equal(i.named(out), 'first')
  assert.deepEqual(i.store().toSorted(), ['first', 'second', 'third'])
})

await test('another build or installation in the same checkout never starts the first one', async (t) => {
  const i = checkoutOf(t)
  await i.install()
  i.commit('second')
  assert.deepEqual((await i.start(['--build'])).log, building('--source'))
  assert.equal(i.built('dist'), 'second')
  assert.deepEqual((await i.start()).log, ['start first'])
  assert.deepEqual(await i.install('other'), [...building('--source'), 'install second'])
  assert.deepEqual((await i.start()).log, ['start first'])
  assert.equal(i.built('dist'), 'first')
  assert.deepEqual((await i.start(['--home', i.home('other')])).log, ['start second'])

  // Without its package an installation does not start with a different one.
  rmSync(join(i.root, '.build'), { recursive: true })
  const missing = await i.start([], 1)
  assert.deepEqual(missing.log, [])
  assert.match(missing.out, /missing in this folder\. Check out commit [0-9a-f]{12} and run .*--build/)
  i.at('first')
  await i.start(['--build'])
  i.at('second')
  assert.deepEqual((await i.start()).log, ['start first'])
})

await test('an installation without a record keeps its package and gets its record', async (t) => {
  const i = checkoutOf(t)
  await i.installPlain()
  i.commit('second')
  await i.install('other')
  assert.equal(i.built('dist'), 'second')
  assert.deepEqual((await i.start()).log, ['start first'])
  const { log, out } = await i.start(['--update'])
  assert.deepEqual(log.slice(-1), ['update second'])
  assert.equal(i.named(out), 'first')
  const { replaces } = json(join(i.root, 'dist/source.json')) as Source & { replaces: object }
  assert.ok('services' in replaces)

  // Without the package only the commit the operator remembers helps.
  await i.installPlain('late')
  rmSync(join(i.root, 'dist'), { recursive: true })
  const missing = await i.start(['--home', i.home('late')], 1)
  assert.deepEqual(missing.log, [])
  assert.match(missing.out, /no record of its commit.*pnpm package/)
})

await test('a failed or interrupted update keeps the installed package until it is finished', async (t) => {
  const i = checkoutOf(t)
  await i.install()
  await i.install('other')
  i.commit('second')
  i.set('refuse')
  assert.match((await i.start(['--update'], 1)).out, /installed version and its data are unchanged/)
  assert.equal(i.built('dist'), 'first')
  i.set('refuse', false)
  i.set('interrupt')
  const stopped = await i.start(['--update'], 1)
  assert.match(stopped.out, /not finished/)
  const blocked = await i.start([], 1)
  assert.deepEqual(blocked.log, [])
  assert.match(blocked.out, /interrupted.*--update/)
  i.set('interrupt', false)
  // Another installation may move on. The update still finishes with its own package and backup.
  i.commit('third')
  const other = await i.start(['--update', '--home', i.home('other')])
  assert.deepEqual(other.log.slice(-1), ['update third'])
  const resumed = await i.start(['--update'])
  assert.deepEqual(resumed.log, ['update second'])
  assert.equal(i.named(resumed.out), 'first')
  assert.equal(i.built('dist'), 'second')
  assert.match(resumed.out, /Install the checked out source/)

  // Without its package an interrupted update names the commit that builds it again.
  i.set('interrupt')
  await i.start(['--update'], 1)
  i.set('interrupt', false)
  rmSync(join(i.root, '.build'), { recursive: true })
  i.commit('fourth')
  const missing = await i.start(['--update'], 1)
  assert.deepEqual(missing.log, [])
  assert.match(missing.out, /interrupted update is missing.*Check out commit/)
  i.at('third')
  assert.deepEqual((await i.start(['--update'])).log.slice(-1), ['update third'])
})

await test('a failure after the change is not reported as an unchanged installation', async (t) => {
  const i = checkoutOf(t)
  await i.install()
  i.commit('second')
  i.set('late')
  const { log, out } = await i.start(['--update'])
  assert.deepEqual(log.slice(-2), ['update second', 'start second'])
  assert.match(out, /update is applied/)
  assert.doesNotMatch(out, /not applied|unchanged/)
  assert.equal(i.named(out), 'first')
})

await test('a second run in the same checkout waits for its turn', async (t) => {
  const i = checkoutOf(t)
  await i.install()
  i.commit('second')
  i.set('hold')
  const running = i.start(['--update'])
  while (!i.lines().includes('pnpm install --frozen-lockfile'))
    await new Promise((done) => setTimeout(done, 20))
  for (const options of [['--update'], ['--build'], []]) {
    const child = spawnSync(process.execPath, ['deploy/start.mjs', '--no-browser', ...options], {
      cwd: i.root,
      env: environment,
      encoding: 'utf8',
    })
    assert.equal(child.status, 1)
    assert.match(child.stderr, /Wait until it has finished/)
  }
  i.set('hold', false)
  assert.deepEqual((await running).log, [...building('--update'), 'update second'])
})

await test('a signed installation never takes a package from source', async (t) => {
  const i = checkoutOf(t)
  await i.install()
  const file = join(i.home('crawlfoundry'), 'instance.json')
  const text = readFileSync(file, 'utf8')
  writeFileSync(file, text.replaceAll(/crawlfoundry\.local\/([a-z]+):/g, 'registry.example/$1@sha256:'))
  i.commit('second')
  for (const options of [['--update'], []]) {
    const { log, out } = await i.start(options, 1)
    assert.deepEqual(log, [])
    assert.match(out, /signed release/)
  }
})

await test('a new installation never uses a package of an earlier pull', async (t) => {
  const i = checkoutOf(t)
  await i.start(['--build'])
  assert.match((await i.start(['--update'], 1)).out, /no finished installation/)
  assert.deepEqual(await i.install(), ['install first'])
  i.commit('second')
  assert.ok((await i.install('other')).includes('install second'))
})

await test('a new installation rebuilds after a local edit at the same commit', async (t) => {
  const i = checkoutOf(t)
  await i.start(['--build'])
  writeFileSync(join(i.root, 'note'), 'local change')
  assert.deepEqual(await i.install(), [...building('--source'), 'install first'])
})

await test('a new installation rebuilds after a local edit was undone', async (t) => {
  const i = checkoutOf(t)
  const file = join(i.root, 'note')
  writeFileSync(file, 'local change')
  await i.start(['--build'])
  writeFileSync(file, 'first')
  assert.deepEqual(await i.install(), [...building('--source'), 'install first'])
})
