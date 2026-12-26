import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { SaveAuditPreferences } from '@crawlfoundry/contracts/audit-preferences'
import { LabPages } from '@crawlfoundry/contracts/audit-performance'
import { SiteCrawl } from '@crawlfoundry/contracts/audit'
import { CrawlDefaults } from '@crawlfoundry/contracts/fetch'
import { Preferences } from '@crawlfoundry/contracts/settings'
import {
  admissions,
  auditPerformance,
  auditPreferences,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, workspaceCommand, workspaceQuery } from './access.ts'
import { renderingEnabled } from './audit.ts'
import { crawlCost } from './crawl-price.ts'
import { personOrGrant } from './person-or-grant.ts'

// What new crawls of a website start with, read and changed one field at a time.
export const CrawlSettings = Preferences.pick({ revision: true, pageLimit: true }).extend({
  ...CrawlDefaults.shape,
  labPages: LabPages,
})
export type CrawlSettings = z.infer<typeof CrawlSettings>
export const ChangeCrawlSettings = CrawlSettings.partial()
export type ChangeCrawlSettings = z.infer<typeof ChangeCrawlSettings>

async function read(tx: Tx, s: Scope): Promise<CrawlSettings> {
  const { revision, pageLimit, crawl } = await settings.crawlDefaults(tx, s)
  return { revision, pageLimit, ...crawl, labPages: await auditPerformance.labPages(tx, s) }
}
export function crawlSettings(db: Database, actor: Principal, site: WorkspaceId) {
  personOrGrant(actor)
  return workspaceQuery(db, actor, site, CrawlSettings, read)
}
export function changeCrawlSettings(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ChangeCrawlSettings,
) {
  personOrGrant(actor)
  const { revision, labPages, pageLimit, ...crawl } = ChangeCrawlSettings.parse(input)
  return workspaceCommand(db, actor, site, async (tx, s) => {
    const current = await settings.crawlDefaults(tx, s)
    if (revision !== undefined && revision !== current.revision) throw new Fault('conflict')
    if (pageLimit !== undefined || Object.keys(crawl).length) {
      const next = Preferences.parse({
        ...current,
        ...(pageLimit !== undefined && { pageLimit }),
        crawl: { ...current.crawl, ...crawl },
      })
      if (!(await settings.store(tx, s, next))) throw new Fault('conflict')
    }
    if (labPages !== undefined) {
      if (!s.writable) throw new Fault('forbidden')
      await auditPerformance.setLabPages(tx, s, labPages)
    }
    return CrawlSettings.parse(await read(tx, s))
  })
}

// The saved crawl profiles and the alert rule share one record. `change` answers the new one.
export function changeAuditPreferences(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  change: (saved: SaveAuditPreferences) => SaveAuditPreferences,
) {
  personOrGrant(actor)
  return workspaceCommand(db, actor, site, async (tx, s) => {
    const { settings: saved } = await auditPreferences.read(tx, s)
    if (!saved) throw new Fault('forbidden')
    if (!(await auditPreferences.save(tx, s, change(saved)))) throw new Fault('conflict')
    const { settings: next } = await auditPreferences.read(tx, s)
    if (!next) throw new Fault('forbidden')
    return next
  })
}

// What a crawl with these choices would check and cost at most. Null: it costs nothing.
export const CrawlPreview = z.strictObject({
  pageLimit: SiteCrawl.shape.pageLimit,
  rendering: CrawlDefaults.shape.rendering,
  labPages: LabPages,
  maximumCents: z.int().nonnegative().nullable(),
  // Whether the website has a public address and the crawler accepts work now.
  origin: z.string().nullable(),
  online: z.boolean(),
})
export type CrawlPreview = z.infer<typeof CrawlPreview>
export function crawlPreview(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: { [K in 'pageLimit' | 'rendering']?: CrawlPreview[K] | undefined },
) {
  personOrGrant(actor)
  return workspaceQuery(db, actor, site, CrawlPreview, async (tx, s) => {
    const saved = await read(tx, s)
    const { pageLimit = saved.pageLimit, rendering = saved.rendering } = input
    const { origin, online } = await admissions.siteCrawlStatus(tx, s)
    const rates = await admissions.computeRates(tx)
    const cost = rates && crawlCost(rates, pageLimit, renderingEnabled(), rendering, saved.labPages)
    return {
      pageLimit,
      rendering,
      labPages: Math.min(pageLimit, saved.labPages),
      maximumCents: cost && cost.maximumCents,
      origin,
      online,
    }
  })
}
