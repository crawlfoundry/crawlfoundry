import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { superviseWorker } from '../../tools/local-worker.ts'

await test('a crash restarts only the worker and shutdown waits for a pending restart', async () => {
  const first = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<void>()
  let launches = 0
  let closed = 0
  const stop = await superviseWorker(async () => {
    const n = ++launches
    if (n === 2) throw new Error('Temporary startup failure')
    if (n === 3) {
      started.resolve()
      await ready.promise
    }
    return {
      exited: n === 1 ? first.promise : new Promise<void>(() => undefined),
      stop: () => {
        closed = n
        return Promise.resolve()
      },
    }
  }, [0, 0])
  first.resolve()
  await started.promise
  const closing = stop()
  ready.resolve()
  await closing
  assert.deepEqual([launches, closed], [3, 3])
})

await test('scheduled restarts are cancelled on shutdown and a crash loop stops at the limit', async () => {
  for (const retry of [true, false]) {
    const exit = Promise.withResolvers<void>()
    let launches = 0
    const stop = await superviseWorker(
      () => {
        launches++
        return Promise.resolve({ exited: exit.promise, stop: () => Promise.resolve() })
      },
      retry ? [60000] : [],
    )
    exit.resolve()
    await setImmediate()
    if (retry) await stop()
    else await assert.rejects(stop(), /Unexpected worker exit/)
    assert.equal(launches, 1)
  }
})
