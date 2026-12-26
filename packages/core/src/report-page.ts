import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { z } from 'zod'
import type { ReportPreview } from '@crawlfoundry/contracts/shared-reports'
import { Fault } from './access.ts'

// Vite builds the page of a report a second time for the server (apps/web/report-page.mjs). It
// lies beside the web app: in web/ of the image, in apps/web/dist of a checkout.
const built = () =>
  [process.env.CF_WEB_DIST, 'web', 'apps/web/dist']
    .flatMap((folder) => (folder ? [resolve(folder, 'report/page.js')] : []))
    .find((path) => existsSync(path))

let writing = 0
// A report as one HTML document with its styles, fonts and pictures, as it looks on the screen.
// Written outside the request event loop and without the process environment, as in import.ts.
export async function reportPage(report: ReportPreview) {
  const file = built()
  if (!file) throw new Fault('unavailable')
  if (writing >= 2) throw new Fault('rate_limited', { retryAfter: 2 })
  const writer = new Worker(file, {
    workerData: report,
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  })
  writing++
  const page = Promise.withResolvers<unknown>()
  const failed = () => page.reject(new Fault('unavailable'))
  const timeout = setTimeout(failed, 10000)
  try {
    writer.once('message', page.resolve)
    writer.once('error', failed)
    writer.once('exit', failed)
    return z.string().parse(await page.promise)
  } finally {
    clearTimeout(timeout)
    await writer.terminate()
    writing--
  }
}
