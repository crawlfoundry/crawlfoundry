import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test, type TestContext } from 'node:test'

// The real start script in a small repository. The packager and the controller only write down
// what the real ones would, tests/fast/source-build.test.ts covers their rules.
const packager = `import { mkdirSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { checkout, replacement } from '../deploy/source-state.mjs'
const home = process.argv[2] === '--update' && process.argv[3]
const dist = home ? '.build/update' : 'dist'
appendFileSync('log', 'package ' + dist + '\\n')
rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })
const source = { build: randomUUID(), ...checkout(process.cwd()), ...(home && { replaces: replacement(process.cwd(), home) }) }
writeFileSync(dist + '/cf.mjs', ${JSON.stringify(`import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
const [action, , home, name, value] = process.argv.slice(2)
appendFileSync('log', action + ' ' + (action === 'update' ? value : relative(process.cwd(), import.meta.dirname)) + '\\n')
const { build, commit, changed } = JSON.parse(readFileSync(join(import.meta.dirname, 'source.json'), 'utf8'))
const journal = join(home, 'update.json')
if (action === 'install') {
  mkdirSync(home, { recursive: true })
  const image = (name) => 'crawlfoundry.local/' + name + ':' + commit.slice(0, 20)
  const images = { CF_APP_IMAGE: image('app'), CF_WORKER_IMAGE: image('worker'), CF_BROWSER_IMAGE: image('browser') }
  writeFileSync(join(home, 'instance.json'), JSON.stringify({ id: 'cf0000000000000000', origin: value, images }))
}
if (action === 'update') {
  if (existsSync('refuse')) process.exit(1)
  if (existsSync('interrupt')) {
    writeFileSync(journal, JSON.stringify({ path: value, before: JSON.parse(readFileSync(join(home, 'instance.json'), 'utf8')) }))
    process.exit(1)
  }
  mkdirSync(dirname(value), { recursive: true })
  writeFileSync(value, 'backup')
  rmSync(journal, { force: true })
}
if (action !== 'start') writeFileSync(join(home, 'source.json'), JSON.stringify({ build, commit, changed }))
`)})
writeFileSync(dist + '/source.json', JSON.stringify(source))
`

async function checkoutOf(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cf-source-start-')))
  t.after(() => {
    rmSync(root, { recursive: true, maxRetries: 3 })
  })
  const tools = join(root, 'path')
  for (const folder of ['deploy/templates', 'tools', 'path'])
    mkdirSync(join(root, folder), { recursive: true })
  for (const file of ['deploy/start.mjs', 'deploy/source-state.mjs'])
    copyFileSync(file, join(root, file))
  const pin = { image: 'image', manifest: 'sha256:0' }
  writeFileSync(
    join(root, 'deploy/templates/images.json'),
    JSON.stringify({ node: pin, postgres: pin, valkey: pin, caddy: pin }),
  )
  writeFileSync(join(root, 'tools/package.mjs'), packager)
  writeFileSync(
    join(root, '.gitignore'),
    ['dist/', '.build/', '.local/', 'log', 'path/', 'refuse', 'interrupt'].join('\n'),
  )
  writeFileSync(join(tools, 'docker'), '#!/bin/sh\necho linux/amd64\n', { mode: 0o755 })
  writeFileSync(join(tools, 'corepack'), '#!/bin/sh\necho "$@" >> log\n', { mode: 0o755 })
  const git = (...args: string[]) => {
    const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@test.example']
    const result = spawnSync('git', [...identity, ...args], { cwd: root, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  const commit = (note: string) => {
    writeFileSync(join(root, 'note'), note)
    git('add', '-A')
    git('commit', '-qm', note)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  commit('first')
  const server = createServer((_, answer) => answer.writeHead(204).end())
  t.after(() => server.close())
  const log = join(root, 'log')
  async function start(args: string[] = [], status = 0) {
    writeFileSync(log, '')
    const child = spawn(process.execPath, [join(root, 'deploy/start.mjs'), '--no-browser', ...args], {
      cwd: root,
      // The cache of the test runner has a relative path and would count as a change here.
      env: {
        ...process.env,
        NODE_COMPILE_CACHE: undefined,
        PATH: tools + delimiter + String(process.env.PATH),
      },
    })
    let out = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => (out += String(part)))
    const code = await new Promise((done) => child.once('close', done))
    assert.equal(code, status, out)
    return { out, log: readFileSync(log, 'utf8').split('\n').filter(Boolean) }
  }
  // The port must be free until the installation begins to answer.
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  await new Promise((done) => server.close(done))
  async function install() {
    const waiting = start(['--port', String(port)])
    while (!existsSync(join(root, '.local/crawlfoundry/instance.json')))
      await new Promise((done) => setTimeout(done, 50))
    await new Promise<void>((done) => server.listen(port, '127.0.0.1', done))
    return waiting
  }
  return { root, git, commit, start, install, home: join(root, '.local/crawlfoundry') }
}
const built = (root: string, folder: string) =>
  (JSON.parse(readFileSync(join(root, folder, 'source.json'), 'utf8')) as { commit: string }).commit
const only = {
  skip: process.platform === 'win32' && 'The stand-ins for Docker and corepack are shell scripts',
}

await test(
  'git pull and one command move an installation from source to the new commit',
  only,
  async (t) => {
    const { root, commit, start, install, home, git } = await checkoutOf(t)
    const first = git('rev-parse', 'HEAD')
    assert.deepEqual((await install()).log, [
      'pnpm install --frozen-lockfile',
      'pnpm build',
      'package dist',
      'install dist',
    ])
    assert.deepEqual((await start()).log, ['start dist'])
    const second = commit('second')
    // A plain start never exchanges the running version, but says how.
    const plain = await start()
    assert.deepEqual(plain.log, ['start dist'])
    assert.match(plain.out, /node deploy\/start\.mjs --update/)
    const { log, out } = await start(['--update'])
    const backup = log[3]?.replace('update ', '') ?? ''
    assert.deepEqual(log, [
      'pnpm install --frozen-lockfile',
      'pnpm build',
      'package .build/update',
      'update ' + backup,
      'start dist',
    ])
    assert.match(backup, /\.local\/backups\/cf0000000000000000-\d+\.cfb$/)
    assert.ok(out.includes(backup))
    assert.equal(built(root, 'dist'), second)
    assert.equal(built(root, '.build/previous'), first)
    assert.equal(built(root, '.local/crawlfoundry'), second)
    // After the way back to the backup the installation runs the previous package again.
    const installed = join(home, 'source.json')
    const record = readFileSync(installed, 'utf8')
    copyFileSync(join(root, '.build/previous/source.json'), installed)
    assert.deepEqual((await start()).log, ['start .build/previous'])
    writeFileSync(installed, record)
    const again = await start(['--update'])
    assert.deepEqual(again.log, ['start dist'])
    assert.match(again.out, /already runs commit/)

    // An older source is refused before anything is built.
    git('checkout', '-q', first)
    const older = await start(['--update'], 1)
    assert.deepEqual(older.log, [])
    assert.match(older.out, /older or separate source/)
    assert.equal(existsSync(join(home, 'update.json')), false)
  },
)

await test(
  'a failed or interrupted update keeps the installed package until it is finished',
  only,
  async (t) => {
    const { root, commit, start, install, git, home } = await checkoutOf(t)
    await install()
    const first = git('rev-parse', 'HEAD')
    const second = commit('second')
    writeFileSync(join(root, 'refuse'), '')
    assert.match((await start(['--update'], 1)).out, /installed version and its data are unchanged/)
    assert.equal(built(root, 'dist'), first)
    rmSync(join(root, 'refuse'))
    writeFileSync(join(root, 'interrupt'), '')
    const stopped = await start(['--update'], 1)
    assert.match(stopped.out, /not finished/)
    const blocked = await start([], 1)
    assert.deepEqual(blocked.log, [])
    assert.match(blocked.out, /interrupted.*--update/)
    rmSync(join(root, 'interrupt'))
    // Newer commits wait. The update finishes with its own package and its own backup.
    commit('third')
    const resumed = await start(['--update'])
    assert.deepEqual(resumed.log, [stopped.log.at(-1), 'start dist'])
    assert.equal(built(root, 'dist'), second)
    assert.match(resumed.out, /Install the checked out source/)

    // A crash between the two moves of the packages heals with the next start.
    const next = join(root, '.build/update')
    mkdirSync(next)
    for (const file of ['cf.mjs', 'source.json'])
      copyFileSync(join(root, 'dist', file), join(next, file))
    rmSync(join(root, 'dist'), { recursive: true })
    assert.deepEqual((await start()).log, ['start dist'])
    assert.equal(built(root, 'dist'), second)
    assert.equal(existsSync(next), false)
    assert.equal(existsSync(join(home, 'update.json')), false)
  },
)

await test('a new installation never uses a package of an earlier pull', only, async (t) => {
  const { commit, start, install } = await checkoutOf(t)
  await start(['--build'])
  assert.match((await start(['--update'], 1)).out, /no finished installation/)
  commit('second')
  assert.ok((await install()).log.includes('package dist'))
})
