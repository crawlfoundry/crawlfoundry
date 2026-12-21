import { setTimeout as wait } from 'node:timers/promises'
import type { PulledTask } from '@crawlfoundry/contracts/agents'
import { infer, operations, Refused, settings, take } from './client.ts'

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

async function run(stop: AbortSignal) {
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
  let completed = 0
  while (completed < config.runs && !stop.aborted) {
    const result = await take(config, stop, watch)
    if (result.task) {
      const state = await execute(config, result.task, stop)
      output(state)
      if (state.status !== 'ready' || !state.released) return 1
      completed++
    } else {
      output({ status: result.status })
      if (result.status !== 'empty') return 1
      if (!watch) break
      await wait(30_000, undefined, { signal: stop })
    }
  }
  return stop.aborted ? 1 : 0
}

const controller = new AbortController()
process.once('SIGINT', () => controller.abort())
process.once('SIGTERM', () => controller.abort())
const stop = AbortSignal.any([controller.signal, AbortSignal.timeout(3_600_000)])
process.exitCode = await run(stop).catch(() => {
  output({ status: stop.aborted ? 'stopped' : 'pickup_failed' })
  return 1
})
