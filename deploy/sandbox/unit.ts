import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'

function systemctl(action: 'show' | 'start' | 'stop') {
  const properties = 'LoadState,ActiveState,NeedDaemonReload,DropInPaths,FragmentPath,InvocationID'
  const result = spawnSync(
    'systemctl',
    [
      '--system',
      '--no-ask-password',
      action,
      ...(action === 'show' ? ['--all', '-p', properties] : []),
      'cf-sandboxd.service',
    ],
    {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin' },
      timeout: action === 'show' ? 5000 : 55000,
      maxBuffer: 8192,
    },
  )
  if (result.status !== 0) throw new Error('Review the local cf-sandboxd system service')
  return result.stdout.split('\n')
}

// Every start receives a fresh systemd invocation ID. Never stop a different
// invocation, even after an independent restart of the exact same unit.
export function sandboxUnit(expected: string) {
  const lines = systemctl('show')
  const property = (key: string) =>
    lines.find((line) => line.startsWith(key + '='))?.slice(key.length + 1)
  const path = property('FragmentPath')
  if (
    property('LoadState') !== 'loaded' ||
    !path?.startsWith('/') ||
    property('DropInPaths') !== '' ||
    property('NeedDaemonReload') !== 'no'
  )
    throw new Error('Check the sandbox service and its loaded configuration')
  const file = lstatSync(path)
  if (
    !file.isFile() ||
    file.uid !== 0 ||
    file.mode & 0o022 ||
    file.size > 16384 ||
    createHash('sha256').update(readFileSync(path)).digest('hex') !== expected
  )
    throw new Error('Use the matching sandbox service unit')
  const state = property('ActiveState')
  if (state === 'inactive' || state === 'failed') return
  const invocation = property('InvocationID')
  if (state !== 'active' || !invocation || !/^[0-9a-f]{32}$/.test(invocation))
    throw new Error('Wait for a stable sandbox service state')
  return invocation
}

export function startSandboxUnit(expected: string) {
  if (sandboxUnit(expected)) return
  systemctl('start')
  const invocation = sandboxUnit(expected)
  if (!invocation) throw new Error('Sandbox service did not start')
  return invocation
}

export function stopSandboxUnit(expected: string, invocation: string) {
  if (sandboxUnit(expected) !== invocation) return
  systemctl('stop')
  if (sandboxUnit(expected)) throw new Error('Sandbox service is still active')
}
