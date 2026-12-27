import { parentPort, workerData } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import { SiteImport } from '@crawlfoundry/contracts/audit'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { z } from 'zod'
import { collect } from './crawl.ts'

// Nothing here opens a connection, reads a filesystem path or executes markup.
const { domain, input } = z.strictObject({ domain: WebsiteDomain, input: SiteImport }).parse(workerData)
const pages = new Map(input.files.map(({ path, html }) => [path, html]))
// A linked page missing from the folder leaves the report incomplete.
let missing = false
const result = await collect(
  'https://' + domain,
  randomUUID(),
  input.pageLimit,
  ({ path }) => {
    const html = pages.get(path)
    // A file missing from a folder is not evidence that the remote site returns 404.
    if (html === undefined) missing = true
    return Promise.resolve(
      html === undefined
        ? { ok: false, reason: 'unsupported' }
        : { ok: true, path, html, status: 200, redirects: 0 },
    )
  },
  AbortSignal.timeout(8000),
  pages.keys(),
  (requested) =>
    requested.endsWith('/index.html')
      ? requested.slice(0, -10)
      : !pages.has(requested) && pages.has(requested + '/')
        ? requested + '/'
        : requested,
)
parentPort?.postMessage(
  result.ok
    ? {
        details: result.details,
        profiles: result.profiles,
        coverage: input.subset || missing ? 'partial' : result.coverage,
      }
    : null,
)
