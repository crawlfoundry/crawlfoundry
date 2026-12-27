import { fork } from 'node:child_process'
import { reportArgs, traceChild } from './node-reports.ts'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import type { AutocompleteConfig } from '@crawlfoundry/core/providers'

type ProcessHandle = {
  exited: Promise<unknown>
  stop(): Promise<void>
}

// Only the persistent developer instance restarts its crawl worker. Postgres
// keeps the original queue, leases and receipts. Never recreate jobs here.
export async function superviseWorker(start: () => Promise<ProcessHandle>, backoff: readonly number[]) {
  const controller = new AbortController()
  const { signal } = controller
  let current = await start()
  const closing = new Promise<void>((resolve) =>
    signal.addEventListener('abort', () => resolve(), { once: true }),
  )
  async function watch() {
    let attempt = 0
    while (!signal.aborted) {
      const readyAt = Date.now()
      await Promise.race([current.exited, closing])
      if (Date.now() - readyAt >= 300_000) attempt = 0
      while (!signal.aborted) {
        const ms = backoff[attempt++]
        if (ms === undefined) throw new Error('Unexpected worker exit')
        await delay(ms, undefined, { signal }).catch(() => undefined)
        if (signal.aborted) return
        try {
          current = await start()
          console.log('Local crawl worker restarted')
          break
        } catch {
          console.error('Local crawl worker could not restart')
        }
      }
    }
    // May also be a new child that became ready while the parent was stopping.
    await current.stop()
  }
  const watched = watch().then(
    () => true,
    () => {
      console.error('Crawl worker stopped. Jobs wait for a restart.')
      return false
    },
  )
  return async () => {
    controller.abort()
    if (!(await watched)) throw new Error('Unexpected worker exit')
  }
}

export async function startWorker(
  url: string,
  epoch: string,
  autocomplete?: AutocompleteConfig,
  suggestionSet?: string,
  simulatedRates?: RateCard,
  fetchSocket?: string,
  restart = false,
) {
  const start = async () => {
    const child = fork(new URL('./sample-worker.ts', import.meta.url), [], {
      execArgv: reportArgs(),
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      // The worker reaches the local site crawl service through this socket only.
      ...(fetchSocket && { env: { ...process.env, CF_FETCH_SOCKET: fetchSocket } }),
    })
    traceChild(child, 'worker')
    const exited = once(child, 'exit')
    let stopping = false
    child.once('exit', (code, signal) => {
      if (!stopping) console.error('Crawl worker exited (' + (signal ?? code) + ').')
    })
    try {
      const ready = once(child, 'message', { signal: AbortSignal.timeout(20000) })
      child.send({ url, epoch, autocomplete, suggestionSet, simulatedRates, site: !!fetchSocket })
      if ((await Promise.race([ready, exited]))[0] !== 'ready')
        throw new Error('Sample worker did not start')
    } catch (error) {
      child.kill()
      await exited.catch(() => undefined)
      throw error
    }
    return {
      exited,
      async stop() {
        if (child.exitCode !== null || child.signalCode !== null) return
        stopping = true
        if (child.connected) child.disconnect()
        const timeout = setTimeout(() => child.kill(), 8000)
        try {
          if ((await exited)[0] !== 0) throw new Error('Unexpected worker exit')
        } finally {
          clearTimeout(timeout)
        }
      },
    }
  }
  return superviseWorker(start, restart ? [1000, 5000, 20_000] : [])
}
