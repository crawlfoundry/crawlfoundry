import { z } from 'zod'
import { CheckLink } from '@crawlfoundry/contracts/agent/backlinks'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { MarketLinks } from '@crawlfoundry/contracts/documents'
import { CheckNumber, CheckPageQuery, checkPageSize } from '@crawlfoundry/contracts/domain-checks'
import { LinkReportDocument } from '@crawlfoundry/contracts/market-reports'
import { domainChecks, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './fault.ts'

// The saved lists of a check of another domain (docs/domain-checks.md) as plain rows, for files
// and for programs.
export const checkLists = [
  'referrers',
  'links',
  'lostLinks',
  'anchors',
  'linkPages',
  'linkHistory',
] as const
export const CheckTable = z.strictObject({
  number: CheckNumber,
  module: z.enum(checkLists).default('referrers'),
})
export type CheckTable = z.output<typeof CheckTable>
const CheckRow = z
  .object({
    ...{ domain: z.string(), url: z.string(), from: z.string(), to: z.string(), date: z.string() },
    ...{ anchor: z.string().nullable(), follow: z.boolean().nullable(), first: z.string().nullable() },
    ...{ links: z.number(), domains: z.number(), rank: z.number(), spam: z.number() },
    status: z.number().nullable(),
    detail: CheckLink,
  })
  .partial()
export type CheckRow = z.infer<typeof CheckRow>
// A file leaves the app and so does an answer to a program. Both need the agreement for their way.
const held = (actor: Principal) => new Fault(actor.kind === 'session' ? 'forbidden' : 'not_shared')

// One stored page, or undefined behind the last one. Raw rows leave after 183 days.
async function pageOf(
  db: Database,
  actor: Principal,
  team: OrganizationId,
  { number, module }: CheckTable,
  at: number,
) {
  const query = CheckPageQuery.parse({ number, module, page: at })
  const page = await db.read(actor, async (tx) => {
    const released = await domainChecks.released(tx, team, query.number, query.module)
    if (released === null) throw new Fault('not_found')
    if (!released) throw held(actor)
    return domainChecks.readPage(tx, team, query.number, query.module, query.page)
  })
  if (!page?.body) return undefined
  const rows =
    module === 'links' || module === 'lostLinks'
      ? MarketLinks.parse(page.body).links.map((link) => ({ ...link, detail: link }))
      : LinkReportDocument.parse(page.body).report.rows
  return { day: page.day, rows: z.array(CheckRow).parse(rows) }
}
// Every page of one list, until one is missing.
export async function* checkRows(
  db: Database,
  actor: Principal,
  team: OrganizationId,
  table: CheckTable,
) {
  for (let at = 1; at <= 1000; at++) {
    const page = await pageOf(db, actor, team, table, at)
    if (!page && at === 1) throw new Fault('not_found')
    if (!page) return
    yield page.rows
  }
}
// Rows from skip on. A stored page is only the last one when it holds fewer rows than fit.
export async function readCheckRows(
  db: Database,
  actor: Principal,
  team: OrganizationId,
  table: CheckTable,
  { skip, limit }: { skip: number; limit: number },
) {
  const rows: CheckRow[] = []
  let day: string | null = null
  for (let at = Math.floor(skip / checkPageSize) + 1; rows.length < limit; at++) {
    const page = await pageOf(db, actor, team, table, at)
    if (!page) break
    day ??= page.day
    const start = Math.max(0, skip - (at - 1) * checkPageSize)
    rows.push(...page.rows.slice(start, start + limit - rows.length))
    if (page.rows.length < checkPageSize) break
  }
  return { day, rows }
}
