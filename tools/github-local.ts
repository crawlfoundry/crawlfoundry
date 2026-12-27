import { spawn } from 'node:child_process'
import { reportArgs, traceChild } from './node-reports.ts'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { githubStoreClient, type GithubRuntime } from '../apps/server/src/github-runtime.ts'

// Runs the GitHub service of the developer installation as its own process, like
// the container of an installation. Only it reads the keys in `directory`. The
// application never waits for it: while it is down, GitHub shows as off.
export async function localGithub(
  context: { origin: string; epoch: string; connectionKey: Buffer },
  directory: string,
  resources: AsyncDisposableStack,
): Promise<GithubRuntime | undefined> {
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    return githubStoreClient(context, start(context, directory, resources))
  } catch {
    // GitHub is optional here. Nothing about it may keep the application from starting.
    console.warn('The local GitHub service could not be prepared. GitHub stays off.')
    return undefined
  }
}

function start(
  context: { origin: string; epoch: string },
  directory: string,
  resources: AsyncDisposableStack,
) {
  const socket =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\crawlfoundry-github-' + randomUUID()
      : join(tmpdir(), 'crawlfoundry-github-' + randomUUID() + '.sock')
  // The service gets no other settings, some of them are credentials.
  const { PATH, SystemRoot, TEMP, TMP } = process.env
  const child = spawn(
    process.execPath,
    [...reportArgs(), fileURLToPath(new URL('./github-service.ts', import.meta.url))],
    {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: {
        PATH,
        SystemRoot,
        TEMP,
        TMP,
        CF_GITHUB_APP: '1',
        CF_GITHUB_STORE: '1',
        CF_GITHUB_DIRECTORY: directory,
        CF_GITHUB_SOCKET: socket,
        CF_ORIGIN: context.origin,
        CF_EPOCH: context.epoch,
      },
      windowsHide: true,
    },
  )
  traceChild(child, 'github')
  let stopping = false
  child.once('error', () => console.error('The local GitHub service did not start. GitHub stays off.'))
  child.once('exit', (code, signal) => {
    if (!stopping)
      console.error(
        'The local GitHub service exited (' + (signal ?? code) + '). GitHub is off until a restart.',
      )
  })
  resources.defer(async () => {
    stopping = true
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    if (child.connected) child.disconnect()
    if (await Promise.race([exited.then(() => true), delay(5000).then(() => false)])) return
    child.kill()
    await exited
  })
  return socket
}
