// One command from a source checkout to the sign-in page. It runs before the
// dependencies are installed and therefore uses Node built-ins only.
//
// Every package this checkout builds stays in .build/packages under its own identity. An
// installation records which one it runs, and only that one ever starts it. dist is a copy.
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'

const [major, minor] = process.versions.node.split('.').map(Number)
if (major !== 24 || minor < 15) {
  console.error('Use Node.js 24.15 or a newer 24 release. This is ' + process.versions.node + '.')
  process.exit(1)
}
// Only a supported Node.js reads these files without a build.
const { requireLocalTools } = await import('./local-engine.ts')
const { localLock } = await import('../apps/external-agent/src/local-lock.ts')
const {
  checkout,
  installed,
  instance,
  journal,
  packageIn,
  packageOf,
  packages,
  packageStore,
  replacement,
} = await import('./source-state.ts')

const root = resolve(import.meta.dirname, '..')
const windows = process.platform === 'win32'
const dist = join(root, 'dist')

const usage = `node deploy/start.mjs [--port 3100] [--home DIR] [--offline] [--no-browser] [--update | --build | --check]
  Builds Crawl Foundry when needed, installs or starts it and opens the sign-in page.
  --update moves the installation to the checked out source and keeps its data. Run git pull first.
  --build only builds a package and copies it to dist, for an installation with its own domain.
  --check tests Node.js, the local Docker engine and the Compose plugin.`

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

function docker(args, failure) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  })
  if (result.error?.code === 'ENOENT')
    throw new Error(
      'Docker was not found. Install Docker Desktop, or Docker Engine with the Compose plugin ' +
        '(https://docs.docker.com/get-started/get-docker/), and open a new terminal.',
    )
  if (result.status !== 0 && failure) throw new Error(failure)
  return result.status === 0 ? result.stdout.trim() : 'stopped'
}

function engine() {
  requireLocalTools(docker)
  return docker(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'])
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

// Two runs would build in the same folders. The kernel releases the lock when this process ends.
async function onlyRun() {
  const lock = await localLock('installation', 'source ' + (windows ? root.toLowerCase() : root))
  if (lock === 'busy')
    throw new Error('Another "node deploy/start.mjs" works in this folder. Wait until it has finished.')
  // Without support for such locks the controller refuses later and says so.
  if (lock !== 'unavailable') lock.unref()
}

async function build(offline, home) {
  const pulls = offline ? undefined : pullBaseImages()
  pnpm('install dependencies', 'install --frozen-lockfile')
  pnpm('build the web app', 'build')
  const args = home ? ['--update', home] : ['--source']
  run(process.execPath, [join(root, 'tools', 'package.mjs'), ...args], { step: 'build the package' })
  await pulls
  const built = packageIn(join(root, '.build', 'package'))
  const folder = join(packageStore(root), built.source.build)
  mkdirSync(packageStore(root), { recursive: true })
  await move(built.folder, folder)
  return packageIn(folder)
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

const same = (a, b) =>
  ['source.json', 'images/release.json', 'cf.mjs'].every((name) => {
    const [one, two] = [a, b].map((pack) => join(pack.folder, name))
    return (
      existsSync(one) === existsSync(two) &&
      (!existsSync(one) || readFileSync(one).equals(readFileSync(two)))
    )
  })

// The guides name dist, so it holds the package of the installation that was handled last. What
// only lies there is kept, because another installation may run it.
async function expose(pack, { required = false } = {}) {
  const current = packageIn(dist)
  if (current && same(current, pack)) return
  const [copy, old] = ['dist-next', 'dist-old'].map((name) => join(root, '.build', name))
  const others = packages(root).filter(({ folder }) => folder !== dist)
  const kept = !current || others.some((other) => same(other, current))
  try {
    for (const folder of [copy, old]) rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
    cpSync(pack.folder, copy, { recursive: true })
    mkdirSync(packageStore(root), { recursive: true })
    if (existsSync(dist))
      await move(dist, kept ? old : join(packageStore(root), current.source?.build ?? randomUUID()))
    await move(copy, dist)
    rmSync(old, { recursive: true, force: true, maxRetries: 3 })
  } catch (error) {
    const message =
      error.message + '\nUntil then use ' + join(pack.folder, 'cf.mjs') + ' in place of dist/cf.mjs.'
    if (required) throw new Error(message)
    console.log(message)
  }
}

// Says how to get a package back that is no longer in this folder.
function rebuild({ source }) {
  if (source?.commit && !source.changed)
    return 'Check out commit ' + source.commit.slice(0, 12) + ' and run "node deploy/start.mjs --build".'
  if (source)
    return (
      'It was built ' +
      (source.commit
        ? 'from commit ' + source.commit.slice(0, 12) + ' with local changes'
        : 'without Git') +
      ' and cannot be built again with certainty. Restore the folder .build from a copy.'
    )
  return (
    'The installation has no record of its commit. Check out the commit you installed from and run ' +
    '"corepack pnpm install --frozen-lockfile", "corepack pnpm build" and "corepack pnpm package".'
  )
}

// Returns whether the update has started the services. A second start would only interrupt the
// automatic backup that begins right after it.
async function update(home, offline, again) {
  const saved = journal(home)
  const before = installed(home)
  replacement(root, home)
  const now = checkout(root)
  const { commit, changed } = before.source ?? {}
  if (!saved && commit && commit === now.commit && !now.changed && !changed) {
    console.log('The installation already runs commit ' + commit.slice(0, 12) + '.')
    return false
  }
  // An interrupted update continues with the package it began with.
  const began = saved?.builds?.to
  let pack = began && packages(root).find(({ source }) => source?.build === began.build)
  if (began?.commit && !pack && began.commit !== now.commit)
    throw new Error(
      'The package of the interrupted update is missing in this folder. Check out commit ' +
        began.commit.slice(0, 12) +
        ' and run "' +
        again +
        '" again.',
    )
  pack ??= await build(offline, home)
  const archive = saved?.path ?? join(dirname(home), 'backups', before.id + '-' + Date.now() + '.cfb')
  const args = ['update', '--home', home, '--archive', archive, ...(offline ? ['--offline'] : [])]
  let complete = true
  console.log('Backing up and updating. Crawl Foundry can pause for a few minutes.')
  try {
    run(process.execPath, [join(pack.folder, 'cf.mjs'), ...args], { step: 'update' })
  } catch {
    if (journal(home))
      throw new Error(
        'The update is not finished. Fix the reported problem and run "' + again + '" again.',
      )
    if (installed(home).source?.build !== pack.source.build)
      throw new Error(
        'The update was not applied. The installed version and its data are unchanged. See above.',
      )
    complete = false
    console.log('The update is applied. Only a later step failed, see above. Starting the new version.')
  }
  await expose(pack)
  // Without a changed program, schema or service file there was neither a backup nor a restart.
  if (!existsSync(archive)) return false
  // A backup is restored with the package that wrote its data.
  const old = packageOf(root, before)
  console.log('Backup from before the update: ' + archive)
  console.log(
    old ? 'Its package: ' + old.folder : 'Its package is missing in this folder. ' + rebuild(before),
  )
  return complete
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
  if (v.build && !v.check) {
    await onlyRun()
    // A package-only build never prefetches Docker images.
    return await expose(await build(true), { required: true })
  }
  await requireDocker(v.check)
  if (v.check) return console.log('Node.js, the local Docker engine and Docker Compose are ready.')
  await onlyRun()

  const home = resolve(v.home ?? join(root, '.local', 'crawlfoundry'))
  const saved = instance(home)?.origin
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
  let running = false
  if (v.update) running = await update(home, v.offline, again)
  else if (journal(home)) throw new Error('An update was interrupted. Finish it with "' + again + '".')
  const { commit, changed } = checkout(root)
  let pack
  if (saved) {
    const state = installed(home)
    pack = packageOf(root, state)
    if (!pack && state.images.CF_APP_IMAGE.includes('@'))
      throw new Error(
        'This installation uses a signed release. Start it with "start" of its signed package.',
      )
    if (!pack)
      throw new Error(
        'The package this installation runs is missing in this folder. ' +
          rebuild(state) +
          ' Then start again.' +
          (started ? ' "' + again + '" moves the installation to the checked out source instead.' : ''),
      )
    if (started && commit && pack.source?.commit !== commit)
      console.log('Starting the installed build. Install the checked out source with "' + again + '".')
  } else {
    // A commit identifies the code only when both the checkout and the package are clean.
    const last = packageIn(dist)
    const reusable = commit && !changed && last?.source?.commit === commit && !last.source.changed
    pack = reusable ? last : await build(v.offline)
  }
  await expose(pack)
  const target = started
    ? ['start', '--home', home]
    : [
        'install',
        '--home',
        home,
        '--origin',
        origin,
        '--mode',
        'caddy',
        ...(v.offline ? ['--offline'] : []),
      ]
  if (!running) run(process.execPath, [join(pack.folder, 'cf.mjs'), ...target], { step: target[0] })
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
