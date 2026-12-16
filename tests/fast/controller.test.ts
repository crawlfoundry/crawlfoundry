import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { lockInstallation } from '../../deploy/lock.ts'

await test('another local controller cannot interrupt a running upgrade and the operating system releases the lock', async () => {
  if (!['linux', 'win32'].includes(process.platform)) return
  const acquire = () =>
    spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
   import {lockInstallation} from './deploy/lock.ts'
   try{ await using controller=await lockInstallation(process.cwd());process.exit(0) }catch {process.exit(2)}
 `,
      ],
      { timeout: 10000 },
    ).status
  {
    await using lock = await lockInstallation('.')
    assert.ok(lock.listening)
    assert.equal(acquire(), 2)
  }
  assert.equal(acquire(), 0)
  assert.equal(acquire(), 0)
})
