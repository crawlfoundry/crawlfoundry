// node tools/test-linux.mjs [--with=<folder>] [the arguments of tools/test.mjs]
// Runs the tests in a Linux container, as the pipeline does. On Windows this is several
// times faster, because no virus scanner checks every database and program file.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile, utimes } from 'node:fs/promises'
import { createServer } from 'node:net'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const root = resolve(import.meta.dirname, '..')
const verify = process.argv.includes('--verify')
if (verify && process.argv.length !== 3) throw new Error('Use --verify alone')
const staging = join(root, '.agent-work', 'staging', 'tests')
await mkdir(staging, { recursive: true })
const list = (...args) =>
  execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean)

// The image depends on the lockfile and the manifests only, so it is rarely built.
const manifests = [
  ...list('package.json', 'apps/*/package.json', 'packages/*/package.json'),
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
].sort()
const recipe = join(root, 'tools', 'test.Dockerfile')
// Only what decides about installed packages needs a new image, not a script or an export.
const contents = await Promise.all(
  manifests.map(async (file) => {
    const text = await readFile(join(root, file), 'utf8')
    if (!file.endsWith('package.json')) return text
    const { name, version, bin, packageManager, pnpm, ...rest } = JSON.parse(text)
    const needs = Object.entries(rest).filter(([key]) => key.endsWith('ependencies'))
    return JSON.stringify(
      {
        name,
        version,
        private: true,
        bin,
        packageManager,
        pnpm,
        ...Object.fromEntries(needs),
      },
      null,
      1,
    )
  }),
)
const hash = createHash('sha256').update(await readFile(recipe))
manifests.forEach((file, index) => hash.update(file).update(contents[index].replaceAll('\r\n', '\n')))
const image = 'crawlfoundry-tests:' + hash.digest('hex').slice(0, 16)
if (spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore', windowsHide: true }).status) {
  const context = await mkdtemp(join(staging, 'image-'))
  try {
    for (const [index, file] of manifests.entries()) {
      await mkdir(dirname(join(context, file)), { recursive: true })
      await writeFile(join(context, file), contents[index])
    }
    const { version } = JSON.parse(
      await readFile(join(root, 'node_modules/playwright/package.json'), 'utf8'),
    )
    execFileSync(
      'docker',
      ['build', '--build-arg', 'PLAYWRIGHT=' + version, '-t', image, '-f', recipe, context],
      {
        stdio: 'inherit',
        windowsHide: true,
      },
    )
  } finally {
    await rm(context, { recursive: true, force: true })
  }
}

// Up to three small runs share this computer. Only a whole group, or nothing named at all,
// gets it alone, unless --parallel says otherwise. The system frees a port even after a
// crash, so no run waits for a dead one.
const wanted = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
const small = wanted.length > 0 && wanted.every((arg) => /\.test\.(ts|mjs)$/.test(arg))
const parallel =
  Number(process.argv.find((arg) => arg.startsWith('--parallel='))?.slice(11)) || (small ? 5 : 0)
const ports = [43101, 43102, 43103]
const slots = []
async function take(port) {
  const slot = createServer()
  slot.listen(port, '127.0.0.1')
  await once(slot, 'listening')
  slots.push(slot)
  return true
}
// Whoever came first is served first. A ticket of a process that has ended does not count.
const line = join(staging, 'queue')
await mkdir(line, { recursive: true })
const ticket = Date.now() + '-' + process.pid
await writeFile(join(line, ticket), '')
// A stale ticket can have the PID of a different process after a reboot.
const waits = async (name) => {
  try {
    process.kill(Number(name.split('-')[1]), 0)
    return Date.now() - (await stat(join(line, name))).mtimeMs < 60_000
  } catch {
    return false
  }
}
for (const needed = parallel ? 1 : ports.length; slots.length < needed;) {
  const now = new Date()
  await utimes(join(line, ticket), now, now)
  let first
  for (const name of (await readdir(line)).sort()) {
    if (await waits(name)) {
      first = name
      break
    }
  }
  if (first === ticket)
    for (const port of ports)
      if (slots.length < needed && !slots.some((slot) => slot.address().port === port))
        await take(port).catch(() => false)
  if (slots.length < needed) await delay(1000)
}
await rm(join(line, ticket), { force: true })

// Sources are copied in, because every access to a mounted Windows folder is slow. Reading
// thousands of small files is slow as well, so one archive holds them all and each run
// only adds the files that changed since. The web app is built inside, so browser tests
// always see the current sources and the folder of a running service stays untouched.
const built = ['apps/lab/dist', 'apps/renderer/dist', 'apps/external-agent/dist']
const outputs = await Promise.all(
  built.map(async (folder) => {
    const entries = await readdir(join(root, folder), { recursive: true, withFileTypes: true })
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  }),
)
const now = {}
await Promise.all(
  [...new Set([...list(), ...outputs.flat()])].map(async (file) => {
    const info = await stat(join(root, file)).catch(() => undefined)
    if (info?.isFile()) now[file] = info.size + ':' + info.mtimeMs
  }),
)
const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar'
const names = join(staging, 'linux-files-' + process.pid)
async function archive(files, target) {
  await writeFile(names, files.join('\n'))
  try {
    execFileSync(tar, ['-czf', target, '-T', names], {
      cwd: root,
      stdio: ['ignore', 'inherit', 'inherit'],
    })
  } finally {
    await rm(names, { force: true })
  }
}
const index = join(staging, 'linux-base.json')
let base = await readFile(index, 'utf8').then(JSON.parse, () => undefined)
const changed = () => Object.keys(now).filter((file) => base.files[file] !== now[file])
if (
  !base ||
  changed().length > 400 ||
  !(await stat(join(staging, base.archive)).catch(() => undefined))
) {
  const previous = base?.archive
  base = { archive: `linux-base-${process.pid}-${Date.now()}.tgz`, files: now }
  await archive(Object.keys(now), join(staging, base.archive))
  await writeFile(index + '.' + process.pid, JSON.stringify(base))
  await rename(index + '.' + process.pid, index)
  // Another run may still be reading the old archive. Then a later run removes it.
  if (previous) await rm(join(staging, previous), { force: true }).catch(() => undefined)
}
const delta = join(staging, 'linux-delta-' + process.pid + '.tgz')
const gone = Object.keys(base.files).filter((file) => !(file in now))
const removed = relative(root, join(staging, 'linux-removed-' + process.pid)).replaceAll('\\', '/')
await writeFile(join(root, removed), gone.map((file) => file + '\0').join(''))
await archive([...changed(), removed], delta)
await rm(join(root, removed), { force: true })
// Logs and measured times come back, so the next run starts the longest files first.
const results = join(staging, 'linux')
await mkdir(results, { recursive: true })
const extra = process.argv.find((arg) => arg.startsWith('--with='))?.slice(7)
const child = spawn(
  'docker',
  [
    ...['run', '--rm', '--init', '--shm-size=2g', '--name', 'crawlfoundry-tests-' + process.pid],
    ...[
      '--tmpfs',
      '/repo/.agent-work:rw,exec,size=10g,uid=1000,gid=1000',
      '--tmpfs',
      '/tmp:rw,exec,size=4g',
    ],
    ...(parallel ? ['--cpus', String(parallel)] : []),
    // The folder mirrors the repository, so planned files can be tested before they are added.
    ...(extra ? ['--mount', `type=bind,source=${resolve(extra)},target=/with,readonly`] : []),
    ...['--mount', `type=bind,source=${results},target=/results`],
    // A mounted archive arrives four times faster than one sent through standard input.
    ...['--mount', `type=bind,source=${staging},target=/sources,readonly`],
    // Chromium keeps its own sandbox on, which needs user namespaces.
    ...['--security-opt', 'seccomp=unconfined', image, 'bash', '-c'],
    `tar xf /sources/${base.archive} && tar xf /sources/${basename(delta)} && xargs -0r rm -f < ${removed} && { [ ! -d /with ] || cp -r /with/. .; } && git init -q . && git add -N . 2>/dev/null || exit 1
    out=.agent-work/staging/tests; mkdir -p $out; cp /results/times.json $out 2>/dev/null
    ${verify ? 'pnpm verify:all' : 'node tools/test.mjs --web "$@"'}; code=$?
    if [ -d $out/logs ]; then cp -r $out/logs $out/times.json /results; fi; exit $code`,
    'tests',
    ...process.argv.slice(2).filter((arg) => !/^--(with|parallel)=/.test(arg)),
    ...(parallel ? ['--parallel=' + parallel] : []),
  ],
  { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true },
)
child.once('close', async (code) => {
  await rm(delta, { force: true })
  for (const slot of slots) slot.close()
  process.exitCode = code ?? 1
})
