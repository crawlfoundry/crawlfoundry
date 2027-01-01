import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { on } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export type Request =
  | { path: '/v1/pair' | '/v1/link'; body: unknown }
  | { action: 'approve' | 'approveForeign' | 'origin' | 'revoke'; id: string }
  | { action: 'wallet' | 'foreignWallet' | 'welcome' | 'payment' | 'reprice' | 'finish' }

export type Exchange = <T>(request: Request) => Promise<T>

// Only the harness comes from this checkout. Resolve even transitive workspace imports
// inside the archive, since pnpm's linked node_modules points back to the current source.
function useArchive() {
  const harness = new URL('./', import.meta.url).href
  const root = process.cwd()
  const parent = pathToFileURL(join(root, 'tests/connect/harness.ts'))
  const entries = new Map<string, string>()
  registerHooks({
    resolve(specifier, context, next) {
      const workspace = /^@crawlfoundry\/([^/]+)/.exec(specifier)
      if (workspace) {
        const name = workspace[1]!
        if (!entries.has(specifier)) {
          const base = existsSync(join(root, 'packages', name)) ? 'packages' : 'apps'
          const folder = join(root, base, name)
          const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as {
            name: string
            exports: Record<string, string>
          }
          assert.equal(manifest.name, workspace[0])
          for (const [part, target] of Object.entries(manifest.exports))
            entries.set(manifest.name + part.slice(1), pathToFileURL(join(folder, target)).href)
        }
        const entry = entries.get(specifier)
        assert.ok(entry, specifier)
        return next(entry, context)
      }
      if (context.parentURL?.startsWith(harness) && specifier.startsWith('../'))
        return next(new URL(specifier, parent).href, context)
      return next(specifier, context)
    },
  })
}

// The same signed JSON as on HTTP, with a private test channel for the payer's actions.
export async function runSide(installation: boolean, peer: ChildProcess | NodeJS.Process) {
  const messages = on(peer, 'message', { close: ['disconnect'] })
  async function receive<T>(): Promise<T> {
    const next = await messages.next()
    assert.ok(!next.done, 'Connect peer exited before completing the exchange')
    return next.value[0] as T
  }
  const send = (message: object | string) => {
    // Without a channel there is no function to call and nothing arrives.
    assert.notEqual(peer.send?.(message), undefined, 'The peer has no channel')
  }
  try {
    if (installation) {
      const { exercise } = await import('./old-installation.ts')
      const key = await receive<string>()
      const exchange: Exchange = async <T>(request: Request) => {
        send(request)
        return receive<T>()
      }
      await exercise(exchange, key, !import.meta.main)
      await exchange({ action: 'finish' })
    } else {
      const { startRelay } = await import('./old-relay.ts')
      await using stack = new AsyncDisposableStack()
      const relay = await startRelay(stack)
      send(relay.key)
      for (;;) {
        const request = await receive<Request>()
        if ('action' in request && request.action === 'finish') {
          send({ done: true })
          break
        }
        send(await relay.handle(request))
      }
    }
  } finally {
    await messages.return?.()
  }
}

if (import.meta.main) {
  useArchive()
  try {
    await runSide(process.argv[2] === 'installation', process)
  } finally {
    if (process.connected) process.disconnect()
  }
}
