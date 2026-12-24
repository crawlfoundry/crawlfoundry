// One long-lived process that runs many test files after each other, so the application
// is loaded and compiled once and not once per file. tools/test.mjs starts it.
import hooks from 'node:async_hooks'
import promises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay, setImmediate as tick } from 'node:timers/promises'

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
// expensive. Here such an error ends the process, and the file runs again on its own.
const { createHook } = hooks
hooks.createHook = () => ({ enable() {}, disable() {} })
await import('node:test')
hooks.createHook = createHook

const state = (globalThis[Symbol.for('crawlfoundry.tests')] = {
  failures: 0,
  tests: 0,
  // tools/test-bundle.mjs adds what services remember between requests, such as rate limits.
  resets: [],
})
const settled = async () => {
  for (let turn = 0; turn < 5; turn++) await tick()
}
// On its own, a process ends once everything a file has started is finished. Here the same
// things get five seconds, then the file runs again on its own.
async function finished(before) {
  const begin = performance.now()
  for (let pause = 2; ; pause = Math.min(pause * 2, 50)) {
    const left = process.getActiveResourcesInfo()
    for (const name of before) if (left.includes(name)) left.splice(left.indexOf(name), 1)
    if (!left.length) return
    if (performance.now() - begin > 5000)
      throw new Error('Still running after the last test: ' + left.join(', '))
    await delay(pause)
  }
}
const { fetch } = globalThis
const env = { ...process.env }
const directory = process.cwd()

let busy = false
for (const event of ['uncaughtException', 'unhandledRejection'])
  process.on(event, (error) => {
    console.error(event, error)
    if (busy) process.exit(1)
    // Something an earlier file left behind. The next file then runs again on its own.
    state.failures++
  })
process.on('message', async ({ file }) => {
  // A file that waits for nothing must end the process, as it does on its own.
  process.channel.unref()
  busy = true
  const before = process.getActiveResourcesInfo()
  try {
    // Every file awaits its tests at the top level, so it has finished once it is loaded.
    await import(file)
    await finished(before)
  } catch (error) {
    state.failures++
    console.error(error)
  }
  await settled()
  if (process.exitCode) state.failures++
  // The next file starts with the same environment as the first one.
  for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name]
  Object.assign(process.env, env)
  process.chdir(directory)
  globalThis.fetch = fetch
  process.exitCode = undefined
  process.channel.ref()
  for (const reset of state.resets) reset()
  busy = false
  const { failures, tests } = state
  process.send({ failures, tests, memory: process.memoryUsage().rss })
  Object.assign(state, { failures: 0, tests: 0 })
})
process.once('disconnect', () => process.exit())
