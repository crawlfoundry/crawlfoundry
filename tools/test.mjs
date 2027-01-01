// node tools/test.mjs [fast|contracts|db|release|browser|file ...] [--parallel=n] [--part=i/n] [--upgrade] [--web]
// A few long-lived processes run all files, each against its own copy of the shared test
// database. A file that fails there runs again on its own once all others have finished, and
// only that result counts.
// --parallel is the number of processors to keep busy. Without it, one in ten stays free, so
// no test runs into a time limit, and free memory limits them as well. --web builds the web
// app first. --part takes every n-th file, so several computers can share the work.
import { fork, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { globSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { availableParallelism, cpus, freemem } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { schemaKey, sharedPostgres } from './shared-postgres.ts'
import { bundleTests } from './test-bundle.mjs'

const groups = ['fast', 'contracts', 'db', 'release', 'browser']
const units = ['apps/external-agent/test/computer.test.mjs', 'packages/knowledge/test/*.test.ts']
const args = process.argv.slice(2)
const flag = args.find((arg) => arg.startsWith('--parallel='))
const share = args.find((arg) => arg.startsWith('--part='))
const [part, parts] = (share ?? '--part=1/1').slice(7).split('/').map(Number)
const wanted = args.filter(
  (arg) => arg !== flag && arg !== share && arg !== '--upgrade' && arg !== '--web',
)
// Each test database then starts as a restored copy of the previous schema.
if (args.includes('--upgrade')) process.env.CF_TEST_UPGRADE = '1'
let parallel = flag ? Number(flag.split('=')[1]) : Math.max(1, Math.round(availableParallelism() * 0.9))
if (
  !Number.isInteger(parallel) ||
  parallel < 1 ||
  !(part >= 1 && part <= parts) ||
  wanted.some((arg) => arg.startsWith('--'))
)
  throw new Error(
    'Usage: node tools/test.mjs [fast|contracts|db|release|browser|file ...] [--parallel=n] [--part=i/n] [--upgrade] [--web]',
  )
const files = [
  ...new Set(
    (wanted.length ? wanted : groups).flatMap((arg) =>
      groups.includes(arg)
        ? [`tests/${arg}/*.test.{ts,mjs}`, ...(arg === 'fast' ? units : [])].flatMap((path) =>
            globSync(path),
          )
        : [arg],
    ),
  ),
]
  .map((file) => file.replaceAll('\\', '/'))
  .sort()
  .filter((_, index) => index % parts === part - 1)
if (!files.length) throw new Error('No tests found')

const staging = join('.agent-work', 'staging', 'tests')
const logs = join(staging, 'logs')
await mkdir(logs, { recursive: true })
const history = join(staging, 'times.json')
const times = await readFile(history, 'utf8').then(JSON.parse, () => ({}))
const kind = (file) => (/^(apps|packages)\//.test(file) ? 'fast' : basename(dirname(file)))
const needsDatabase = files.some((file) => kind(file) !== 'fast')
// How busy one file keeps the computer, together with its database and browser, in tenths
// of a processor. Measured over a tenth of all files. It needs about as many tenths of a
// gigabyte.
const inBrowser = (file) => kind(file) === 'browser'
const weight = (file) => (inBrowser(file) ? 13 : 10)
// Long files first, so none of them starts when everything else has finished. Files with a
// browser are spread evenly over the run. Side by side they would need the most memory at
// once and leave no small files for the rest of the processors.
const expected = (file) => times[file] ?? (inBrowser(file) ? 15_000 : 5000)
function spread(list) {
  const sorted = list.toSorted((a, b) => expected(b) - expected(a))
  const whole = sorted.reduce((sum, file) => sum + expected(file), 0)
  let before = 0
  return sorted.map((file) => {
    const place = before / whole
    before += expected(file)
    return { file, place }
  })
}
const queue = [true, false]
  .flatMap((browser) => spread(files.filter((file) => inBrowser(file) === browser)))
  .sort((a, b) => a.place - b.place)
  .map(({ file }) => file)
const failed = []
const retried = []
let stocking = true
const stockFile = 'tools/shared-postgres.ts'

async function keepStock() {
  // The built copy knows exactly the migrations of this run, also when one was added since.
  const { sharedPostgres } = await import(pathToFileURL(bundled(resolve(stockFile))).href)
  await using server = await sharedPostgres()
  while (stocking) {
    // Every process keeps the copies it has used, so few new ones are needed at a time.
    await server.stock(Math.ceil(parallel / 2))
    await delay(200)
  }
}

const env = {
  ...process.env,
  NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? join(staging, 'cache'),
}
const collect = (child, output = []) => {
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => output.push(chunk))
  return output
}

// The first failure an output names. Without one, its end says why the process stopped.
const failure = (text) => {
  const start = text.indexOf('Failed test: ')
  return start < 0 ? text.slice(-4000) : text.slice(start, start + 4000)
}

async function report(file, begin, output, bad) {
  const took = performance.now() - begin
  // The time of a failure says nothing about the next run.
  if (!bad) times[file] = Math.round(took)
  const text = Buffer.concat(output).toString()
  await writeFile(join(logs, `${kind(file)}-${basename(file)}.log`), text)
  console.log(`${bad ? 'FAIL' : 'ok  '} ${(took / 1000).toFixed(1).padStart(6)}s ${file}`)
  if (bad) failed.push({ file, output: text })
}

function host(...args) {
  const child = fork(resolve('tools/test-host.mjs'), args, {
    execArgv: [
      '--test-reporter=' + pathToFileURL(resolve('tools/test-reporter.mjs')).href,
      '--test-reporter-destination=stdout',
    ],
    env,
    silent: true,
    windowsHide: true,
  })
  const closed = once(child, 'close').catch(() => undefined)
  return { child, output: collect(child), closed }
}

// Ends a process with everything it has started. Its last output can arrive after its answer.
async function end({ child, closed }) {
  const running = child.exitCode === null && child.signalCode === null
  if (running && process.platform === 'win32')
    spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true })
  else if (running) {
    const table = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout ?? ''
    const started = Map.groupBy(
      table
        .trim()
        .split('\n')
        .map((line) => line.trim().split(/\s+/).map(Number)),
      ([, parent]) => parent,
    )
    const kill = (pid) => {
      for (const [below] of started.get(pid) ?? []) kill(below)
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // It has ended meanwhile.
      }
    }
    // The database package answers the ordinary signal itself and would keep the process.
    kill(child.pid)
  }
  await Promise.race([closed, delay(1000)])
}

// Node keeps a process open as long as a test has no result. A file that reports nothing for
// this long waits for something that never comes and would hold up the whole run. The longest
// files take about a minute, also with everything else running beside them.
const patience = (file) => Math.max(180_000, 5 * (times[file] ?? 0))
// Whether the file has passed, and the memory its process then needs.
async function ask({ child, output }, file) {
  const limit = patience(file)
  const ended = new AbortController()
  const { signal } = ended
  let timer
  const quiet = new Promise((done) => {
    const heard = () => {
      clearTimeout(timer)
      timer = setTimeout(done, limit, `Ended after ${limit / 1000} seconds without any result`)
    }
    heard()
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', heard)
      signal.addEventListener('abort', () => stream.off('data', heard))
    }
  })
  child.send({ file: pathToFileURL(file.endsWith('.ts') ? bundled(resolve(file)) : resolve(file)).href })
  const result = await Promise.race([
    once(child, 'message', { signal }).then(([answer]) => answer),
    once(child, 'exit', { signal }).then(() => 'The process ended before the file was finished'),
    quiet,
  ])
  ended.abort()
  clearTimeout(timer)
  if (typeof result === 'string') output.push(Buffer.from('\n' + result + '\n'))
  return { passed: result.failures === 0, memory: result.memory }
}

const idle = []
// The process used last, so there are never more of them than necessary. One that has a
// browser already goes to a file that needs it. If there is none, splice takes the last.
function reuse(file) {
  const [found] = idle.splice(
    idle.findLastIndex((process) => process.browser === inBrowser(file)),
    1,
  )
  return found
}
// Node returns little memory, so a process that has grown is replaced.
const grown = 700e6
async function run(file) {
  const begin = performance.now()
  if (file.endsWith('.ts')) {
    const current = reuse(file) ?? host()
    current.browser ||= inBrowser(file)
    // What an earlier file left behind can fail this one, so its late output belongs here too.
    const earlier = current.output.splice(0)
    const { passed, memory } = await ask(current, file)
    if (passed) {
      await report(file, begin, current.output, false)
      if (memory < grown) idle.push(current)
      else await end(current)
      return
    }
    await end(current)
    const text = Buffer.concat([...earlier, ...current.output]).toString()
    const log = join(logs, `${kind(file)}-${basename(file)}.shared.log`)
    await writeFile(log, text)
    retried.push({ file, log, output: text })
    console.log(`redo ${((performance.now() - begin) / 1000).toFixed(1).padStart(6)}s ${file}`)
    return
  }
  await alone(file)
}
async function alone(file) {
  const begin = performance.now()
  const own = host('alone')
  const { passed } = await ask(own, file)
  await end(own)
  await report(file, begin, own.output, !passed)
}

async function runAll() {
  const running = new Set()
  let busy = 0
  while (queue.length || running.size) {
    // The next file may exceed the limit by half of its weight, so the average meets it. None
    // is preferred for being small, or the large ones would be left over.
    const [file] = queue
    if (file && (!running.size || busy + weight(file) / 2 <= parallel * 10)) {
      queue.shift()
      busy += weight(file)
      const task = run(file).then(() => {
        busy -= weight(file)
        running.delete(task)
      })
      running.add(task)
    } else await Promise.race(running)
  }
  // Beside other files the second run would only measure the same crowded computer.
  for (const { file } of retried) await alone(file)
  for (const { child } of idle) if (child.connected) child.disconnect()
}

// Seconds this computer has worked and rested since it started.
const load = () => {
  const times = cpus().map((cpu) => cpu.times)
  const idle = times.reduce((sum, time) => sum + time.idle, 0) / 1000
  const all = times.reduce((sum, time) => sum + Object.values(time).reduce((a, b) => a + b), 0) / 1000
  return { busy: all - idle, all }
}

// Runs from several terminals must not replace each other's files.
const output = resolve(staging, 'bundle', String(process.pid))
const begin = performance.now()
let bundled
const web =
  args.includes('--web') &&
  once(
    spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error'], {
      cwd: 'apps/web',
      stdio: 'inherit',
      windowsHide: true,
    }),
    'close',
  )
// Installing the schema takes as long as the build. If a migration changes meanwhile, this
// fails or stays unused, and the built copy installs the right one.
const template = needsDatabase
  ? sharedPostgres().then(async (server) => {
      await server.stock(1)
      await server.close()
    })
  : undefined
template?.catch(() => undefined)
for (;;) {
  const schema = await schemaKey()
  bundled = await bundleTests(
    [...files.filter((file) => file.endsWith('.ts')), ...(needsDatabase ? [stockFile] : [])],
    output,
  )
  if (schema !== (await schemaKey())) continue
  await template?.catch(() => undefined)
  env.CF_TEST_SCHEMA = process.env.CF_TEST_SCHEMA = schema
  break
}
// A build ended by a signal has no code. The old files would still be there.
if (web && (await web)[0] !== 0) throw new Error('The web app could not be built')
console.log(`Prepared in ${((performance.now() - begin) / 1000).toFixed(1)}s`)
if (!flag) {
  // A container can have less memory than its computer. Two gigabytes stay free.
  const free = Math.min(freemem(), process.availableMemory()) / 1e9
  const most = Math.max(1, Math.floor(free - 2))
  if (most < parallel) {
    console.log(
      `${free.toFixed(1)} GB of memory are free, so only ${most} of ${parallel} processors are used`,
    )
    parallel = most
  }
}
const stock = needsDatabase ? keepStock() : undefined
const before = load()
await runAll()
const after = load()
stocking = false
await stock
await rm(output, { recursive: true, force: true })
await writeFile(history, JSON.stringify(times, null, 1))
for (const { file, output } of failed) console.log(`\n=== ${file}\n${failure(output)}`)
for (const { file, log, output } of retried)
  console.log(`\n=== ${file} ran again on its own, first result in ${log}\n${failure(output)}`)
const seconds = Math.round((performance.now() - begin) / 1000)
const used = ((after.busy - before.busy) / (after.all - before.all)) * cpus().length
console.log(`\n${used.toFixed(1)} of ${cpus().length} processors were busy`)
console.log(
  `\n${files.length} files, ${failed.length} failed, ${retried.length} ran again, ${Math.floor(seconds / 60)}m ${seconds % 60}s`,
)
process.exitCode = failed.length ? 1 : 0
