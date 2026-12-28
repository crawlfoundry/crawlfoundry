// One command from a source checkout to the sign-in page. It runs before the
// dependencies are installed and therefore uses Node built-ins only.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { checkout, readJson, replacement } from './source-state.mjs'

const root = resolve(import.meta.dirname, '..')
const windows = process.platform === 'win32'
const dist = join(root, 'dist')
// An update is built beside the installed package and takes its place only after it succeeded.
const next = join(root, '.build', 'update')
const previous = join(root, '.build', 'previous')

const usage = `node deploy/start.mjs [--port 3100] [--home DIR] [--offline] [--no-browser] [--update | --build | --check]
  Builds Crawl Foundry when needed, installs or starts it and opens the sign-in page.
  --update moves the installation to the checked out source and keeps its data. Run git pull first.
  --build only builds the package in dist, for an installation with its own domain.
  --check only tests Node.js and Docker.`

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
    ...options,
  })
  if (result.status !== 0) throw new Error('The step "' + options.step + '" failed. See above.')
}
// corepack is a batch file on Windows and needs the shell there. Every command is constant.
const pnpm = (step, command) => run('corepack pnpm ' + command, [], { step, shell: true })

const engine = () => {
  const result = spawnSync('docker', ['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  })
  if (result.error?.code === 'ENOENT') return 'missing'
  return result.status === 0 ? result.stdout.trim() : 'stopped'
}

async function requireDocker(check) {
  let state = engine()
  const desktop = join(process.env.ProgramFiles ?? '', 'Docker', 'Docker', 'Docker Desktop.exe')
  if (state === 'stopped' && windows && !check && existsSync(desktop)) {
    console.log('Starting Docker Desktop')
    spawn(desktop, { detached: true, stdio: 'ignore' }).unref()
    for (let n = 0; n < 90 && state === 'stopped'; n++) {
      await wait(2000)
      state = engine()
    }
  }
  if (state === 'missing')
    throw new Error(
      'Docker was not found. Install Docker Desktop, or Docker Engine with the Compose plugin ' +
        '(https://docs.docker.com/get-started/get-docker/), and open a new terminal.',
    )
  if (state === 'stopped')
    throw new Error(
      windows
        ? 'Docker Desktop does not answer. Open it and follow its message. It needs hardware virtualization. ' +
            'Without it use "corepack pnpm dev:local".'
        : 'The Docker engine does not answer. Start the docker service and check that this account may use it.',
    )
  if (state !== 'linux/amd64')
    throw new Error('A Linux amd64 Docker engine is required. This engine reports ' + state + '.')
}

const answers = (port) =>
  new Promise((done) => {
    const socket = connect({ host: '127.0.0.1', port, timeout: 2000 })
    const end = (used) => {
      socket.destroy()
      done(used)
    }
    socket.once('connect', () => end(true))
    socket.once('timeout', () => end(false))
    socket.once('error', () => end(false))
  })

// Fetch the pinned base images while the packages are installed. A failed
// download is no error here, the controller repeats and reports it.
function pullBaseImages() {
  const pins = JSON.parse(readFileSync(join(root, 'deploy', 'templates', 'images.json'), 'utf8'))
  return Promise.all(
    ['node', 'postgres', 'valkey', 'caddy'].map(
      (name) =>
        new Promise((done) => {
          const ref = pins[name].image + '@' + pins[name].manifest
          spawn('docker', ['pull', '--quiet', '--platform', 'linux/amd64', ref], {
            stdio: 'ignore',
            windowsHide: true,
          })
            .on('error', done)
            .on('close', done)
        }),
    ),
  )
}

async function build(offline, home) {
  const pulls = offline ? undefined : pullBaseImages()
  pnpm('install dependencies', 'install --frozen-lockfile')
  pnpm('build the web app', 'build')
  const args = home ? ['--update', home] : ['--source']
  run(process.execPath, [join(root, 'tools', 'package.mjs'), ...args], { step: 'build the package' })
  await pulls
}

// Windows refuses to move a folder while a virus scanner still reads the new files.
async function move(from, to) {
  for (let n = 0; ; n++)
    try {
      return renameSync(from, to)
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
      if (n === 20)
        throw new Error('Another program uses ' + from + '. Close it and run the same command again.')
      await wait(500)
    }
}

// The installation records the build it runs. That build becomes the package in dist, also when an
// earlier attempt stopped halfway.
async function adopt(home) {
  const built = readJson(join(next, 'source.json'))?.build
  if (!built || built !== readJson(join(home, 'source.json'))?.build) return
  if (existsSync(join(home, 'update.json'))) return
  if (existsSync(dist)) {
    rmSync(previous, { recursive: true, force: true, maxRetries: 3 })
    await move(dist, previous)
  }
  await move(next, dist)
}

async function update(home, offline, again) {
  const journal = join(home, 'update.json')
  const saved = readJson(journal)
  const { installation, commit } = replacement(root, home)
  const now = checkout(root)
  const runs = readJson(join(home, 'source.json'))
  if (!saved && commit && commit === now.commit && !now.changed && !runs.changed)
    return console.log('The installation already runs commit ' + commit.slice(0, 12) + '.')
  // An interrupted update continues with the package it began with.
  if (!saved || readJson(join(next, 'source.json'))?.replaces?.installation !== installation)
    await build(offline, home)
  const archive = saved?.path ?? join(dirname(home), 'backups', installation + '-' + Date.now() + '.cfb')
  const args = ['update', '--home', home, '--archive', archive, ...(offline ? ['--offline'] : [])]
  console.log('Backing up and updating. Crawl Foundry can pause for a few minutes.')
  try {
    run(process.execPath, [join(next, 'cf.mjs'), ...args], { step: 'update' })
  } catch {
    throw new Error(
      existsSync(journal)
        ? 'The update is not finished. Fix the reported problem and run "' + again + '" again.'
        : 'The update was not applied. The installed version and its data are unchanged. See above.',
    )
  }
  await adopt(home)
  if (existsSync(archive))
    console.log('Backup from before the update: ' + archive + '\nThe previous package: ' + previous)
}

function openBrowser(origin) {
  const [command, args] = windows
    ? ['explorer.exe', [origin]]
    : process.platform === 'darwin'
      ? ['open', [origin]]
      : ['xdg-open', [origin]]
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return
  spawn(command, args, { detached: true, stdio: 'ignore' })
    .on('error', () => undefined)
    .unref()
}

async function main() {
  const { values: v } = parseArgs({
    options: {
      port: { type: 'string' },
      home: { type: 'string' },
      offline: { type: 'boolean' },
      'no-browser': { type: 'boolean' },
      update: { type: 'boolean' },
      build: { type: 'boolean' },
      check: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (v.help) return console.log(usage)
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major !== 24 || minor < 15)
    throw new Error('Use Node.js 24.15 or a newer 24 release. This is ' + process.versions.node + '.')
  if (v.build) return await build(v.offline)
  await requireDocker(v.check)
  if (v.check) return console.log('Node.js and the local Docker engine are ready.')

  const home = resolve(v.home ?? join(root, '.local', 'crawlfoundry'))
  const file = join(home, 'instance.json')
  const saved = readJson(file)?.origin
  const wanted = v.port && 'http://127.0.0.1:' + v.port
  if (saved && wanted && saved !== wanted)
    throw new Error(
      home + ' is already installed as ' + saved + '. Omit --port or choose another --home.',
    )
  const origin = saved ?? wanted ?? 'http://127.0.0.1:3100'

  // The controller checks this again. Here it saves the wait for the build.
  if (!saved && (await answers(Number(new URL(origin).port || 80))))
    throw new Error(
      origin + ' is already in use on this computer. Choose another port, for example --port 3200.',
    )
  const started = saved && !existsSync(join(home, 'initializing'))
  const again = 'node deploy/start.mjs --update' + (v.home ? ' --home "' + home + '"' : '')
  if (v.update && !started) throw new Error('There is no finished installation in ' + home + '.')
  if (started) await adopt(home)
  if (v.update) await update(home, v.offline, again)
  else if (existsSync(join(home, 'update.json')))
    throw new Error('An update was interrupted. Finish it with "' + again + '".')
  const { commit } = checkout(root)
  const runs = readJson(join(started ? home : dist, 'source.json'))
  // A package from an earlier pull must not become a new installation.
  if (!existsSync(join(dist, 'cf.mjs')) || (!saved && (!runs || runs.commit !== commit)))
    await build(v.offline)
  else if (started && commit && runs?.commit !== commit)
    console.log('Starting the installed build. Install the checked out source with "' + again + '".')
  // A backup from before an update is restored with the previous package, which then stays in charge.
  const older = started && runs && readJson(join(previous, 'source.json'))?.build === runs.build
  run(
    process.execPath,
    [
      join(older ? previous : dist, 'cf.mjs'),
      ...(started
        ? ['start', '--home', home]
        : ['install', '--home', home, '--origin', origin, '--mode', 'caddy']),
      ...(v.offline && !started ? ['--offline'] : []),
    ],
    { step: started ? 'start' : 'install' },
  )
  const ready = () =>
    fetch(origin + '/health', { signal: AbortSignal.timeout(5000) }).then(
      (response) => response.status === 204,
      () => false,
    )
  // Certificates of HTTPS origins may only be trusted by the browser.
  for (let n = 0; origin.startsWith('http:') && !(await ready()); n++) {
    if (n === 60) throw new Error(origin + ' does not answer. Run "node dist/cf.mjs status".')
    await wait(1000)
  }
  console.log('Ready: ' + origin)
  if (!v['no-browser']) openBrowser(origin)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
