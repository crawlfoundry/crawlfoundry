import { renderSocket } from '@crawlfoundry/contracts/render'
import { launchBrowser, verifyRenderer } from './browser.ts'
import { serve } from './service.ts'

async function start() {
  const browser = await launchBrowser()
  let stopping = false
  function stop(status: number) {
    if (stopping) return
    stopping = true
    process.exitCode = status
    server.close()
    server.closeAllConnections()
    void browser.close().catch(() => undefined)
    setTimeout(() => process.exit(status), 5000).unref()
  }
  // Open the socket only after a full offline render ran script, DOM changes and layout.
  const server = await verifyRenderer(browser)
    .then(() => serve(renderSocket, browser, () => stop(1)))
    .catch(async (error: unknown) => {
      await browser.close().catch(() => undefined)
      throw error
    })
  browser.once('disconnected', () => stop(1))
  process.once('SIGINT', () => stop(0))
  process.once('SIGTERM', () => stop(0))
}

function fail() {
  console.error('Cannot start the isolated renderer with its Chromium sandbox.')
  process.exit(1)
}
// A browser call that never settles during launch, self-check, listen or cleanup
// must still end the process so the container restarts. The budget covers the 20 s
// launch and two 15 s self-check attempts with reserve.
const startup = setTimeout(fail, 55_000)
start().then(() => clearTimeout(startup), fail)
