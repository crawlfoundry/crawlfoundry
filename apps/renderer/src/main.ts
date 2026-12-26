import type { Server } from 'node:http'
import { renderSocket } from '@crawlfoundry/contracts/render'
import { browserCandidates, launchBrowser, verifyRenderer } from './browser.ts'
import { poolOptions, RenderPool } from './pool.ts'
import { serve } from './service.ts'

const whole = (value: string | undefined, fallback: number) => {
  const n = Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : fallback
}

// The first browser that renders the offline probe. The headless shell is tried first.
async function firstBrowser() {
  for (const executable of browserCandidates()) {
    const browser = await launchBrowser(executable).catch(() => undefined)
    if (!browser) continue
    try {
      await verifyRenderer(browser)
      return { browser, executable }
    } catch {
      await browser.close().catch(() => undefined)
    }
  }
  throw new Error('No browser passed the renderer self-check.')
}

async function start() {
  const heapMb = whole(process.env.CF_RENDER_TAB_HEAP_MB, 512)
  const { browser, executable } = await firstBrowser()
  let stopping = false
  let server: Server | undefined = undefined
  const pool = new RenderPool(
    () => launchBrowser(executable, heapMb),
    poolOptions(),
    () => stop(1),
  )
  pool.adopt(browser)
  function stop(status: number) {
    if (stopping) return
    stopping = true
    process.exitCode = status
    server?.close()
    server?.closeAllConnections()
    pool.close().catch(() => undefined)
    setTimeout(() => process.exit(status), 5000).unref()
  }
  // Open the socket only after a full offline render ran script, DOM changes and layout.
  server = await serve(process.env.CF_RENDER_SOCKET ?? renderSocket, pool, {
    cacheBytes: whole(process.env.CF_RENDER_CACHE_MB, 64) * 1024 * 1024,
    launch: () => launchBrowser(executable, heapMb),
  }).catch(async (error: unknown) => {
    await pool.close()
    throw error
  })
  process.once('SIGINT', () => stop(0))
  process.once('SIGTERM', () => stop(0))
  // A local launcher (tools/developer.ts) closes its IPC channel to stop the renderer.
  if (process.send) process.once('disconnect', () => stop(0))
}

// The sandboxed service answers its operator in one fixed sentence without a cause.
function fail() {
  process.stderr.write('Cannot start the isolated renderer with its Chromium sandbox.\n')
  process.exit(1)
}
// A browser call that never settles during launch, self-check, listen or cleanup
// must still end the process so the container restarts. The budget covers two
// 20 s launches and the self-checks with reserve.
const startup = setTimeout(fail, 90_000)
start().then(() => clearTimeout(startup), fail)
