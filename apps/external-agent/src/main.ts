import { setTimeout as wait } from 'node:timers/promises'
import type { PulledTask } from '@crawlfoundry/contracts/agents'
import { infer, operations, Refused, settings, take, unreachable } from './client.ts'
import { localLock } from './local-lock.ts'

type Settings = NonNullable<ReturnType<typeof settings>>

// Renew only while inference is in progress. A revoked key, changed task,
// paused agent or unreachable server stops the local request as well.
async function monitor(
  signal: AbortSignal,
  run: AbortController,
  report: ReturnType<typeof operations>['report'],
) {
  try {
    while (!signal.aborted) {
      await wait(5000, undefined, { signal })
      await report(signal, false)
    }
  } catch {
    if (!signal.aborted) run.abort()
  }
}

async function execute(config: Settings, task: PulledTask, stop: AbortSignal) {
  const { propose, release, report } = operations(config, task)
  let status: 'failed' | 'stopped' | 'ready' | 'unconfirmed' = 'failed'
  let outcome: 'failed' | 'released' = 'failed'
  const run = new AbortController()
  const remaining = Math.max(0, Math.min(config.timeout, task.leaseUntil - Date.now() - 1000))
  const signal = AbortSignal.any([stop, run.signal, AbortSignal.timeout(remaining)])
  try {
    if (!remaining) throw new Error('Expired claim')
    await report(signal, true)
    const finished = new AbortController()
    const watch = monitor(AbortSignal.any([signal, finished.signal]), run, report)
    const proposal = await infer(config, task, signal).finally(async () => {
      finished.abort()
      await watch
    })
    signal.throwIfAborted()
    // A submission may commit even if every response is lost. Hand the
    // claim back neutrally unless the server explicitly refused the call.
    status = 'unconfirmed'
    outcome = 'released'
    await propose(signal, proposal)
    status = 'ready'
  } catch (error) {
    if (error instanceof Refused) outcome = 'failed'
    if (signal.aborted && status !== 'unconfirmed') status = 'stopped'
  }
  // An independent short deadline allows a hand-back even after SIGTERM.
  const released = await release(outcome).then(
    () => true,
    () => false,
  )
  return { status, runId: task.runId, packageId: task.packageId, released }
}

function output(result: object) {
  process.stdout.write(JSON.stringify(result) + '\n')
}

async function attempt(config: Settings, stop: AbortSignal, watch: boolean) {
  const lock = config.slot ? await localLock('agent-slot', config.slot) : undefined
  if (typeof lock === 'string') return { status: lock === 'busy' ? 'slot_busy' : 'slot_unavailable' }
  try {
    const { task, status } = await take(config, stop, watch)
    // Keep the slot until the hand-back completes. Never hold it while polling.
    return task ? await execute(config, task, stop) : { status }
  } finally {
    await lock?.[Symbol.asyncDispose]()
  }
}

async function run(interrupt: AbortSignal) {
  const config = settings(process.env)
  if (!config) {
    output({ status: 'invalid_configuration' })
    return 2
  }
  const watch = process.argv[2] === '--watch'
  if (process.argv.length > (watch ? 3 : 2)) {
    output({ status: 'invalid_arguments' })
    return 2
  }
  const hours = watch ? config.hours : 1
  const stop = AbortSignal.any([interrupt, AbortSignal.timeout(hours * 3_600_000)])
  let completed = 0
  while (completed < config.runs && !stop.aborted) {
    // A long connection survives a restart or an outage of the server. A
    // refusal, an ended key or a revoked key still ends the program.
    const state = await attempt(config, stop, watch).catch((error: unknown) => {
      if (stop.aborted) return { status: 'stopped' }
      if (hours > 1 && unreachable(error)) return { status: 'unreachable' }
      throw error
    })
    output(state)
    if ('released' in state) {
      if (state.status !== 'ready' || !state.released) return 1
      completed++
    } else {
      if (!['empty', 'unreachable'].includes(state.status) && !(watch && state.status === 'slot_busy'))
        return 1
      if (!watch) break
      await wait(30_000, undefined, { signal: stop }).catch(() => output({ status: 'stopped' }))
    }
  }
  return stop.aborted ? 1 : 0
}

const controller = new AbortController()
process.once('SIGINT', () => controller.abort())
process.once('SIGTERM', () => controller.abort())
process.exitCode = await run(controller.signal).catch(() => {
  output({ status: 'pickup_failed' })
  return 1
})
