import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

export async function socket() {
  if (process.platform === 'win32') return '\\\\.\\pipe\\cf-' + randomUUID()
  await mkdir('.agent-work/staging', { recursive: true })
  return resolve('.agent-work/staging/' + randomUUID() + '.sock')
}

export function assertGatewayRefused(route: string, settings: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, ['apps/worker/src/browser.ts'], {
    env: { ...settings, CF_FETCH_SOCKET: route },
    windowsHide: true,
    encoding: 'utf8',
    timeout: 5000,
  })
  assert.equal(result.status, 1)
  assert.equal(result.stderr.trim(), 'Fetch socket or isolation policy could not start')
  assert.equal(result.stdout, '')
}
