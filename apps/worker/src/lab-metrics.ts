import type { OperationId } from '@crawlfoundry/contracts/access'
import type { PageResources } from '@crawlfoundry/contracts/audit-performance'
import type { LabClient } from '@crawlfoundry/contracts/lab'
import { auditPerformance as rules } from '@crawlfoundry/core'
import { auditPerformance, type Database } from '@crawlfoundry/database'
import { createLabClient, measureLabRun } from './lab-client.ts'

// Resource counts of the pages a run fetched, kept per effect until the worker
// stores them after publication. A run that never publishes is dropped later.
type Capture = { origin: string; at: number; pages: Map<string, PageResources> }
const captures = new Map<string, Capture>()

// measure returns the counts in column order for the crawl journal. restore
// takes them back for a page a continued run replays from that journal.
const counts = (value: unknown): value is number[] =>
  Array.isArray(value) &&
  value.length === 11 &&
  value.every((n) => Number.isInteger(n) && n >= 0 && n <= 32767)

export function capturePerformance(effectId: string, origin: string) {
  for (const [key, old] of captures) if (Date.now() - old.at > 6 * 3_600_000) captures.delete(key)
  const capture: Capture = { origin, at: Date.now(), pages: new Map() }
  captures.set(effectId, capture)
  return {
    measure: (path: string, html: string) => {
      const found = rules.pageResources(html, capture.origin)
      capture.pages.set(path, found)
      return auditPerformance.counts(found)
    },
    restore: (path: string, resources: unknown) => {
      if (counts(resources)) capture.pages.set(path, auditPerformance.resources(resources))
    },
  }
}

export function dropPerformance(effectId: string) {
  captures.delete(effectId)
}

let cachedKey: string | undefined
let cachedClient: LabClient | undefined

function configuredClient() {
  const key = (process.env.CF_LAB_URLS ?? '') + '\0' + (process.env.CF_LAB_SECRET ?? '')
  if (cachedClient && cachedKey === key) return cachedClient
  cachedClient = createLabClient()
  cachedKey = key
  return cachedClient
}

const running = new Set<Promise<void>>()
export const labsIdle = () => Promise.allSettled([...running])

// Called after processAudit. Stores the counts of the published run once, then
// measures its sample against the external lab service instances in the background.
// Errors and unavailable lab instances never fail the crawl.
export async function storePerformance(
  db: Database,
  operationId: OperationId,
  signal: AbortSignal,
  onError: (error: unknown) => void,
  client?: LabClient,
) {
  for (const [effectId, capture] of captures) {
    let activeClient = client
    if (!activeClient) {
      try {
        activeClient = configuredClient()
      } catch (error) {
        onError(error)
      }
    }
    const enabled = !!activeClient && activeClient.urls.length > 0
    const result = await auditPerformance.store(db, operationId, effectId, {
      lab: enabled,
      pages: [...capture.pages].map(([path, found]) => [path, ...auditPerformance.counts(found)]),
    })
    if (result === undefined) continue
    captures.delete(effectId)
    if (!result?.stored || !enabled || !activeClient) return
    const sample = rules.labSample([...capture.pages.keys()], result.pages)
    const labClient = activeClient
    const task = (async () => {
      // A newer run of the same website may have superseded this one while it waited.
      const reused = await auditPerformance.startLab(db, operationId, effectId, sample)
      if (!reused) return
      const missing = sample.filter((path) => !reused.includes(path))
      // Rule set 13. Desktop after mobile for the pages this run measures. Reused mobile
      // results keep their own run's desktop values.
      const lab = missing.length
        ? await measureLabRun(labClient, capture.origin, missing, signal, {
            contact: process.env.CF_CRAWL_CONTACT,
            onPage: (path, page) => auditPerformance.storeLabPage(db, operationId, effectId, path, page),
            desktop: true,
            onDesktop: (path, page) =>
              auditPerformance.storeLabPage(db, operationId, effectId, path, page, 'desktop'),
          })
        : { browser: null, state: 'measured' as const, pages: [] }
      // The desktop state is stored while the run still counts as running.
      if ('desktop' in lab && lab.desktop)
        await auditPerformance.storeDesktopLab(db, operationId, effectId, lab.desktop.state)
      await auditPerformance.storeLab(db, operationId, effectId, {
        browser: lab.browser,
        state: lab.state,
        pages: lab.pages,
      })
    })().catch(onError)
    running.add(task)
    void task.finally(() => running.delete(task)).catch(() => undefined)
    return
  }
}
