import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { text } from 'node:stream/consumers'

export async function socket() {
  if (process.platform === 'win32') return '\\\\.\\pipe\\cf-' + randomUUID()
  await mkdir('.agent-work/staging', { recursive: true })
  return resolve('.agent-work/staging/' + randomUUID() + '.sock')
}

export async function assertGatewayRefused(route: string, settings: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, ['apps/worker/src/browser.ts'], {
    env: { ...settings, CF_FETCH_SOCKET: route },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5000,
  })
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, 'close'),
  ])
  assert.equal(child.exitCode, 1)
  assert.equal(stderr.trim(), 'Fetch socket or isolation policy could not start')
  assert.equal(stdout, '')
}
