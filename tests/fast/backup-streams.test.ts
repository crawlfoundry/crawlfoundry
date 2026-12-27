import {
  archiveName,
  inventory,
  cleanInterrupted,
  copyArchive,
  exportArchive,
} from '../../deploy/backup-files.ts'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtempDisposable, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { test } from 'node:test'
import { makeKey, seal, unlock } from '../../deploy/archive.ts'
import { checkOptions, initOptions, resetCheck } from '../../deploy/backup-check.ts'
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

await test('a killed writer leaves no visible automatic archive, a wrong key cannot replace the verified copy', async () => {
  await using fixture = await scratch()
  const { path } = fixture
  const { source, at } = description
  const name = archiveName(source, at)
  const folder = join(path, 'backups')
  await mkdir(folder)
  const partial = join(folder, name + '.pending.0123456789abcdef.partial')
  await writeFile(partial, 'unfinished')
  await writeFile(join(folder, 'manual.cfb'), 'keep')
  await cleanInterrupted(folder, source)
  assert.deepEqual(await readdir(folder), ['manual.cfb'])
  assert.deepEqual(await inventory(folder, source), { times: [], bytes: 0 })
  const key = join(path, 'key'),
    wrong = join(path, 'wrong'),
    assets = join(path, 'web')
  await mkdir(assets)
  await makeKey(key)
  await makeKey(wrong)
  const main = dump(100, 30),
    tracking = dump(200, 40)
  const file = join(folder, name)
  try {
    await seal(file, key, assets, description, main.database, main.finished, tracking)
    await assert.rejects(unlock(file, wrong, path))
    await assert.rejects(unlock(file, key, path, AbortSignal.abort()), { name: 'AbortError' })
    const target = join(path, name)
    await copyArchive(file, target)
    await assert.rejects(copyArchive(file, target))
    await exportArchive(file, target)
    await assert.rejects(exportArchive(file, join(folder, 'manual.cfb')), /Different backup/)
    await using restored = await unlock(target, key, path)
    assert.deepEqual(await buffer(restored.database()), main.expected)
    assert.ok(restored.tracking)
    assert.deepEqual(await buffer(restored.tracking()), tracking.expected)
  } finally {
    main.close()
    tracking.close()
  }
})

await test('verification refuses to reset any other path and has space for restore locks', async () => {
  await using fixture = await scratch()
  await mkdir(join(fixture.path, 'data'))
  await writeFile(join(fixture.path, 'data', 'PG_VERSION'), '18')
  await assert.rejects(resetCheck(fixture.path), /Unexpected verification directory/)
  assert.deepEqual(await readdir(join(fixture.path, 'data')), ['PG_VERSION'])
  const recipe = await readFile('deploy/Dockerfile', 'utf8')
  assert.ok(recipe.includes('COPY --from=pgtools /usr/share/icu/ /usr/share/icu/'))
  assert.ok(
    recipe
      .replaceAll('\r', '')
      .includes(
        'USER 1000:1000\nRUN --mount=type=tmpfs,target=/tmp /opt/pg/bin/initdb -D /tmp/data ' +
          initOptions.join(' ') +
          '\nUSER root\n# End backup tools',
      ),
  )
  assert.match(checkOptions, /max_locks_per_transaction=256/)
  assert.match(checkOptions, /listen_addresses=''/)
})
