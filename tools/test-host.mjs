// One long-lived process that runs many test files after each other, so the application
// is loaded and compiled once and not once per file. tools/test.mjs starts it. With the
// argument "alone" it runs a single file, whose result counts.
import hooks from 'node:async_hooks'
import promises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay, setImmediate as tick } from 'node:timers/promises'
import { stop } from 'esbuild'

// Every start of the application checks about 450 migrations. They never change during a run.
const migrations = fileURLToPath(new URL('../packages/database/migrations/', import.meta.url))
const { readFile } = promises
const kept = new Map()
promises.readFile = (path, options) => {
  const name = path instanceof URL && path.protocol === 'file:' ? fileURLToPath(path) : path
  if (options !== 'utf8' || typeof name !== 'string' || !name.startsWith(migrations))
    return readFile(path, options)
  const text = kept.get(name) ?? readFile(name, options)
  kept.set(name, text)
  return text
}
syncBuiltinESMExports()

// node:test follows every promise to know which test an uncaught error belongs to, which is
// expensive. Among other files such an error ends the process, and the file runs again on
// its own.
const alone = process.argv[2] === 'alone'
if (!alone) {
  const { createHook } = hooks
  hooks.createHook = () => ({ enable() {}, disable() {} })
  await import('node:test')
  hooks.createHook = createHook
}

const { state } = await import('./test-reporter.mjs')

// Shared modules recognize a process with several files by this. tools/test-bundle.mjs adds
// what services remember between requests, such as rate limits.
const resets = []
if (!alone) globalThis[Symbol.for('crawlfoundry.tests')] = { resets }
const settled = async () => {
  for (let turn = 0; turn < 5; turn++) await tick()
}
// A process would end once everything a file has started is finished. After the last test
// the same things get a few seconds here. Without this, a server that a failed test leaves
// open would hold up the whole run.
const patience = alone ? 10_000 : 5000
async function finished(before) {
  // Not every file waits for its own tests.
  await settled()
  if (state.open) await new Promise((done) => (state.idle = done))
  const begin = performance.now()
  for (let pause = 2; ; pause = Math.min(pause * 2, 50)) {
    const left = process.getActiveResourcesInfo()
    for (const name of before) if (left.includes(name)) left.splice(left.indexOf(name), 1)
    if (!left.length) return
    if (performance.now() - begin > patience)
      throw new Error('Still running after the last test: ' + left.join(', '))
    await delay(pause)
  }
}
const { fetch } = globalThis
const env = { ...process.env }
const directory = process.cwd()

// Node opens these on first use. That must not look like something a file has left behind.
void [process.stdin, process.stdout, process.stderr]
let busy = false
if (!alone)
  for (const event of ['uncaughtException', 'unhandledRejection'])
    process.on(event, (error) => {
      console.error(event, error)
      // Between two files it is something an earlier one left behind. The next file then runs
      // again on its own.
      state.failures++
      // The runner ends this process together with everything it has started.
      if (busy) process.send({ failures: 1 })
    })
process.on('message', async ({ file }) => {
  // A file that waits for nothing must end the process, as it does on its own.
  process.channel.unref()
  busy = true
  const before = process.getActiveResourcesInfo()
  try {
    await import(file)
    await finished(before)
  } catch (error) {
    state.failures++
    console.error(error)
  }
  await settled()
  if (process.exitCode) state.failures++
  if (!state.tests && !state.failures) {
    console.error('This file contains no test')
    state.failures++
  }
  // A bundler that a test has started would keep its memory as long as this process runs.
  await stop()
  // The next file starts with the same environment as the first one.
  for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name]
  Object.assign(process.env, env)
  process.chdir(directory)
  globalThis.fetch = fetch
  process.exitCode = undefined
  process.channel.ref()
  for (const reset of resets) reset()
  busy = false
  process.send({ failures: state.failures, memory: process.memoryUsage().rss })
  Object.assign(state, { failures: 0, tests: 0, open: 0, idle: undefined })
})
process.once('disconnect', () => process.exit())
