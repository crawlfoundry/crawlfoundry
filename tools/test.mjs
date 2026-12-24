// node tools/test.mjs [fast|contracts|db|release|browser|file ...] [--parallel=n] [--upgrade] [--web]
// A few long-lived processes run all files, each against its own copy of the shared test
// database. A file that fails there runs again on its own, and only that result counts.
// --parallel is the number of processors to keep busy. Without it, free memory limits them
// as well. --web builds the web app first.
import { fork, spawn } from 'node:child_process'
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
const wanted = args.filter((arg) => arg !== flag && arg !== '--upgrade' && arg !== '--web')
// Each test database then starts as a restored copy of the previous schema.
if (args.includes('--upgrade')) process.env.CF_TEST_UPGRADE = '1'
let parallel = flag ? Number(flag.split('=')[1]) : availableParallelism()
if (!Number.isInteger(parallel) || parallel < 1 || wanted.some((arg) => arg.startsWith('--')))
  throw new Error(
    'Usage: node tools/test.mjs [fast|contracts|db|release|browser|file ...] [--parallel=n] [--upgrade] [--web]',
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
].map((file) => file.replaceAll('\\', '/'))
if (!files.length) throw new Error('No tests found')

const staging = join('.agent-work', 'staging', 'tests')
const logs = join(staging, 'logs')
await mkdir(logs, { recursive: true })
const history = join(staging, 'times.json')
const times = await readFile(history, 'utf8').then(JSON.parse, () => ({}))
// Long files first, so none of them starts when everything else has finished.
const queue = files.toSorted((a, b) => (times[b] ?? 60_000) - (times[a] ?? 60_000))
const kind = (file) => (/^(apps|packages)\//.test(file) ? 'fast' : basename(dirname(file)))
const needsDatabase = files.some((file) => kind(file) !== 'fast')
// How busy one file keeps the computer, together with its database and browser, in tenths
// of a processor. It needs about as many tenths of a gigabyte.
const weight = (file) => (kind(file) === 'browser' ? 14 : 8)
const failed = []
const retried = []
let stocking = true
const stockFile = 'tools/shared-postgres.ts'

async function keepStock() {
  // The built copy knows exactly the migrations of this run, also when one was added since.
  const { sharedPostgres } = await import(pathToFileURL(bundled(resolve(stockFile))).href)
  await using server = await sharedPostgres()
  while (stocking) {
    await server.stock(parallel)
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
  const start = text.search(/failing tests:|Failed test: /)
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

async function alone(file) {
  const begin = performance.now()
  const script = file.endsWith('.ts') ? bundled(resolve(file)) : file
  const child = spawn(process.execPath, ['--test-reporter=spec', script], { env, windowsHide: true })
  const output = collect(child)
  const [code] = await once(child, 'close')
  // A process ended by a signal has no code.
  await report(file, begin, output, code !== 0)
}

function host() {
  const child = fork(resolve('tools/test-host.mjs'), {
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

// Returns whether the process can take another file.
async function shared({ child, output, closed }, file) {
  const begin = performance.now()
  // What an earlier file left behind can fail this one, so its late output belongs here too.
  const earlier = output.splice(0)
  const ended = new AbortController()
  const answer = Promise.race([
    once(child, 'message', ended).then(([result]) => result),
    once(child, 'exit', ended).then(() => undefined),
  ])
  child.send({ file: pathToFileURL(bundled(resolve(file))).href })
  const result = await answer
  ended.abort()
  if (result?.tests && !result.failures) {
    await report(file, begin, output, false)
    return result.memory < 1e9
  }
  // The database package answers the ordinary signal itself and would keep the process.
  // Its last output can arrive after its answer.
  child.kill('SIGKILL')
  await Promise.race([closed, delay(1000)])
  const text = Buffer.concat([...earlier, ...output]).toString()
  const log = join(logs, `${kind(file)}-${basename(file)}.shared.log`)
  await writeFile(log, text)
  retried.push({ file, log, output: text })
  console.log(`redo ${((performance.now() - begin) / 1000).toFixed(1).padStart(6)}s ${file}`)
  await alone(file)
  return false
}

const idle = []
async function run(file) {
  if (!file.endsWith('.ts')) return alone(file)
  // The process used last, so there are never more of them than necessary.
  const current = idle.pop() ?? host()
  if (await shared(current, file)) idle.push(current)
  else current.child.kill('SIGKILL')
}

async function runAll() {
  const running = new Set()
  let busy = 0
  while (queue.length || running.size) {
    const index = queue.findIndex((file) => !running.size || busy + weight(file) <= parallel * 10)
    if (index >= 0) {
      const [file] = queue.splice(index, 1)
      busy += weight(file)
      const task = run(file).then(() => {
        busy -= weight(file)
        running.delete(task)
      })
      running.add(task)
    } else await Promise.race(running)
  }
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
