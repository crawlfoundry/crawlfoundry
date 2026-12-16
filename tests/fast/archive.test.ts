import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes, randomUUID } from 'node:crypto'
import { join, resolve, dirname } from 'node:path'
import { mkdir, mkdtemp, realpath, readdir, rm, writeFile, readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { recoveryReceipts } from '../../deploy/receipts.ts'
import { makeKey, seal, unlock } from '../../deploy/archive.ts'

await test('deletion replay retains the second batch across a restart without the source', async () => {
  const base = resolve('.agent-work/staging')
  await mkdir(base, { recursive: true })
  const parent = await realpath(base)
  const home = await mkdtemp(join(parent, 'receipts-'))
  try {
    const epoch = randomUUID()
    const receipts = Array.from({ length: 33 }, () => randomBytes(32).toString('hex'))
    assert.deepEqual(recoveryReceipts(home, epoch, receipts), receipts)
    assert.deepEqual(recoveryReceipts(home, epoch, []), receipts)
    assert.throws(() => recoveryReceipts(home, randomUUID(), []))
    const extra = randomBytes(32).toString('hex')
    assert.deepEqual(recoveryReceipts(home, epoch, [...receipts.slice(0, 32), extra]), [
      ...receipts,
      extra,
    ])
    await writeFile(join(home, 'erasure-replay.json'), 'incomplete')
    assert.throws(() => recoveryReceipts(home, epoch, []))
  } finally {
    if (dirname(home) === parent && (await realpath(home)) === home) await rm(home, { recursive: true })
  }
})
await test('authenticated archives bind files and a complete database stream, reject truncation, substitution and overwritten paths', async () => {
  const base = resolve('.agent-work/staging')
  await mkdir(base, { recursive: true })
  const parent = await realpath(base)
  const dir = await mkdtemp(join(parent, 'archive-'))
  try {
    const assets = join(dir, 'assets')
    await mkdir(assets)
    const file = join(dir, 'archives', 'backup.cfb')
    const key = join(dir, 'keys', 'recovery')
    await makeKey(key)
    await assert.rejects(makeKey(key))
    const other = key + '2'
    await makeKey(other)
    const raw = Buffer.concat([Buffer.from('PGDMP'), randomBytes(65536)])
    const backup = (at: string, complete = Promise.resolve()) =>
      seal(
        at,
        key,
        assets,
        { version: '0.0.1', schema: 8, source: 'cf9081726354453627', at: Date.now() },
        Readable.from([raw]),
        complete,
      )
    const data = Buffer.from('private bytes to keep in an archive')
    await writeFile(join(assets, 'index-test.js'), data)
    await assert.rejects(backup(key + '-archive'), /separate/)
    const info = await backup(file)
    await assert.rejects(backup(file), { code: 'EEXIST' })
    const contents = await readFile(file)
    assert.ok(!contents.includes(data) && !contents.includes(raw) && !contents.includes('index-test'))
    await assert.rejects(unlock(file, other, dir))
    const modified = Buffer.from(contents)
    modified[132] = (modified[132] ?? 0) ^ 1
    for (const bad of [contents.subarray(0, 20), contents.subarray(0, -1), modified]) {
      const path = join(dir, 'damaged')
      await writeFile(path, bad)
      await assert.rejects(unlock(path, key, dir))
    }
    const restored = join(dir, 'verified')
    {
      await using copy = await unlock(file, key, dir)
      assert.deepEqual(copy.info, info)
      assert.ok(raw.equals(await buffer(copy.database())))
      await copy.restoreAssets(restored)
      await copy.restoreAssets(restored)
      const asset = join(restored, 'index-test.js')
      assert.deepEqual(await readFile(asset), data)
      await writeFile(asset, 'different')
      await assert.rejects(copy.restoreAssets(restored))
      assert.equal(await readFile(asset, 'utf8'), 'different')
    }
    const rejected = Promise.reject(new Error('dump failed'))
    rejected.catch(() => undefined)
    await assert.rejects(backup(file + '2', rejected), /dump failed/)
    assert.deepEqual(await readdir(dirname(file)), ['backup.cfb'])
    assert.ok(!(await readdir(dir)).some((name) => name.startsWith('.cf-restore-')))
  } finally {
    assert.equal(dirname(dir), parent)
    assert.equal(await realpath(dir), dir)
    await rm(dir, { recursive: true })
  }
})
