import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtempDisposable, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { test } from 'node:test'
import { makeKey, seal, unlock } from '../../deploy/archive.ts'
import { captureDump } from '../../deploy/dump.ts'

async function scratch() {
  const root = resolve('.agent-work/staging')
  await mkdir(root, { recursive: true })
  return mkdtempDisposable(join(root, 'backup-streams-'))
}

function dump(bytes: number, value: number, fail = false) {
  const child = spawn(
    process.execPath,
    [
      '-e',
      `process.stdout.write(Buffer.concat([Buffer.from('PGDMP'), Buffer.alloc(${bytes}, ${value})]))
       process.exitCode = ${fail ? 1 : 0}`,
    ],
    { windowsHide: true },
  )
  child.stderr.resume()
  return {
    ...captureDump(child),
    expected: Buffer.concat([Buffer.from('PGDMP'), Buffer.alloc(bytes, value)]),
  }
}

const description = {
  version: '0.0.2',
  source: 'cf9081726354453627',
  schema: 14,
  at: Date.now(),
  tracking: { version: '3.5.1', id: randomUUID() },
} as const

for (const [mainSize, trackingSize] of [
  [2011, 359],
  [800000, 24000],
  [1050000, 1300001],
] as const) {
  await test(`pg_dump preserves both streams at ${mainSize} and ${trackingSize} bytes`, async () => {
    await using fixture = await scratch()
    const assets = join(fixture.path, 'assets')
    const key = join(fixture.path, 'key')
    const file = join(fixture.path, 'archives', 'pair.cfb')
    await mkdir(assets)
    await makeKey(key)
    const main = dump(mainSize, 17)
    const tracking = dump(trackingSize, 233)
    try {
      // Force the small processes to exit before their streams are consumed.
      for (const stream of [main, tracking]) {
        if (stream.expected.length < stream.database.readableHighWaterMark) await stream.finished
      }
      await seal(file, key, assets, description, main.database, main.finished, tracking)
      await using copy = await unlock(file, key, fixture.path)
      assert.ok(copy.tracking)
      assert.ok((await buffer(copy.database())).equals(main.expected))
      assert.ok((await buffer(copy.tracking())).equals(tracking.expected))
    } finally {
      main.close()
      tracking.close()
    }
  })
}

await test('a failed second pg_dump never publishes an archive or leaves a partial file', async () => {
  await using fixture = await scratch()
  const key = join(fixture.path, 'key')
  const assets = join(fixture.path, 'assets')
  const archives = join(fixture.path, 'archives')
  await mkdir(assets)
  await makeKey(key)
  const main = dump(250000, 34)
  const tracking = dump(300, 127, true)
  try {
    await assert.rejects(tracking.finished, /PostgreSQL backup or restore failed/)
    await assert.rejects(
      seal(join(archives, 'pair.cfb'), key, assets, description, main.database, main.finished, tracking),
      /PostgreSQL backup or restore failed/,
    )
    assert.deepEqual(await readdir(archives), [])
  } finally {
    main.close()
    tracking.close()
  }
})

await test('aborting a blocked pg_dump releases its pipe and rejects completion', async () => {
  const pending = dump(2000000, 51)
  pending.close()
  await assert.rejects(pending.finished)
  assert.ok(pending.database.destroyed)
})
