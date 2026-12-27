import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { superviseWorker } from '../../tools/local-worker.ts'
import { ChildProcess } from 'node:child_process'
import { backgroundStarted, logOutput, traceLocalWork } from '@crawlfoundry/core/log'
import { reportArgs, traceChild } from '../../tools/node-reports.ts'

await test('local worker forwards only report options and logs the last work before exit', () => {
  const expected = ['--report-on-fatalerror', '--report-exclude-env', '--report-directory=local reports']
  assert.deepEqual(reportArgs(['--inspect', ...expected, '--require', 'private']), expected)
  assert.deepEqual(reportArgs(['--report-directory', 'local reports']), [expected[2]])
  assert.deepEqual(reportArgs(['--report-on-fatalerror']), expected.slice(0, 2))
  const lines: Record<string, unknown>[] = []
  const write = logOutput.write
  try {
    logOutput.write = (line) => void lines.push(JSON.parse(line) as Record<string, unknown>)
    const child = new ChildProcess()
    Object.defineProperty(child, 'pid', { value: process.pid })
    traceChild(child, 'worker')
    traceLocalWork('worker')
    backgroundStarted('heartbeat')
    backgroundStarted('cleanup')
    child.emit('exit', 17, null)
  } finally {
    traceLocalWork(undefined)
    logOutput.write = write
  }
  assert.deepEqual(
    lines.map((line) => line.event),
    ['process.started', 'background.started', 'background.started', 'process.ended'],
  )
  for (const line of lines) {
    assert.equal(line.role, 'worker')
    assert.equal(line.pid, process.pid)
    assert.ok(Number.isInteger(line.at))
  }
  assert.equal(lines.at(-2)?.kind, 'cleanup')
  assert.equal(lines.at(-1)?.exitCode, 17)
})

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
