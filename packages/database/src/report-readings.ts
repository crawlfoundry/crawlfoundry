import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Window } from '@crawlfoundry/contracts/analytics'
import { TrendStats } from '@crawlfoundry/contracts/audit-stats'
import { LinkList, ReportBrand, type DocumentId } from '@crawlfoundry/contracts/documents'
import { PeriodSeries, ReportData, StoredSeries } from '@crawlfoundry/contracts/monitoring'
import { ReportSnapshot } from '@crawlfoundry/contracts/shared-reports'
import { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import type { Scope } from './access.ts'
import type { LinkDocument } from './backlinks.ts'
import type { Tx } from './connection.ts'
import { Document, named } from './domain-profile.ts'
import { movers, rowsSql, timeline } from './rankings.ts'
import { cannibalization, serpOverview } from './rankings-depth.ts'

// Stored readings of one report period (report_readings.sql). A request reads them for one
// website, the worker for the edition it is issuing. Both follow the same rules.
const count = z.int().nonnegative()
const time = z.int().positive()
const { site, readings } = ReportSnapshot.shape
const Source = z.strictObject({
  provider: z.string(),
  restored: z.boolean(),
  createdAt: time,
  fetchedAt: time.nullable(),
  receivedAt: time.nullable(),
  failure: z.string().nullable(),
  snapshot: ReportData.nullable(),
  periods: z
    .array(z.strictObject({ fetchedAt: time, failure: z.string().nullable(), series: PeriodSeries }))
    .max(2),
  stored: z.array(StoredSeries).max(9),
})
const audit = site.shape.latest
  .unwrap()
  .omit({ workspaceId: true, domain: true, health: true, levels: true })
  .extend({
    origin: z.string().nullable(),
    stats: TrendStats.pick({
      checked: true,
      errors: true,
      affected: true,
      levels: true,
      rules: true,
    }).nullable(),
  })
const Task = z.record(z.string(), z.unknown())
const Raw = z.strictObject({
  workspaceId: site.shape.workspaceId,
  domain: site.shape.domain,
  modules: site.shape.modules,
  withheld: ReportSnapshot.shape.withheld,
  sources: z.strictObject({ monitoring: Source.optional(), googleSearch: Source.optional() }),
  audit: audit.nullable(),
  keywords: z
    .strictObject({
      tracked: count,
      measured: count,
      top: count,
      unconfirmed: count,
      from: time.nullable(),
      to: time.nullable(),
    })
    .nullable(),
  rival: z
    .strictObject({
      id: z.uuid(),
      domain: z.string(),
      market: z.string(),
      language: z.string(),
      total: count,
      rows: z.array(
        z.strictObject({ observedAt: time, own: z.int().nullable(), other: z.int().nullable() }),
      ),
    })
    .nullable(),
  links: LinkList.nullable(),
  // Bought lists of linking domains and link totals. held: some stay out for lack of an agreement.
  linkLists: z
    .strictObject({
      held: z.boolean(),
      documents: z.array(
        Document.transform((row) => ({ ...row, body: named(row.body) }) as LinkDocument),
      ),
    })
    .nullable(),
  visibility: z
    .strictObject({
      prompts: count,
      answers: z.array(
        z.strictObject({
          id: z.uuid(),
          prompt: z.uuid(),
          model: z.string(),
          provider: VisibilityProvider.nullable(),
          origin: z.string(),
          observedAt: time,
          mentioned: z.boolean().nullable(),
          cited: z.boolean().nullable(),
          // Only while an answer is not counted yet.
          response: z.string().optional(),
          citations: z.array(z.string()).nullable().optional(),
          brand: z.string().nullable().optional(),
        }),
      ),
    })
    .nullable(),
  areas: z.union([
    z.tuple([]),
    readings.shape.localTotals.unwrap().extend({ rows: readings.shape.local }),
  ]),
  impact: readings.shape.impact.shape.measurements,
  work: z.array(Task).max(5000),
})
export type RawReadings = z.infer<typeof Raw>

export async function read(tx: Tx, s: Scope, period: Window, rival?: DocumentId) {
  const result = await tx.execute(
    sql`SELECT app.report_readings(${s.site},${period.from}::date,${period.to}::date,${rival ?? null}::uuid) AS value`,
  )
  return Raw.parse(result.rows[0]?.value)
}

const Edition = z.strictObject({
  cadence: z.enum(['weekly', 'monthly']),
  title: z.string().min(1).max(200),
  period: z.strictObject({ from: z.iso.date(), to: z.iso.date() }),
  // The report the schedule repeats. The composer reads what it knows of it.
  template: z.looseObject({ sections: z.array(z.record(z.string(), z.string())) }),
  brand: ReportBrand.nullable(),
  readings: Raw,
})
export type Edition = z.infer<typeof Edition>
// Null for a paused, ended or already issued edition.
export async function readEdition(tx: Tx, delivery: string) {
  const result = await tx.execute(sql`SELECT app.report_edition_read(${delivery}) AS value`)
  const value = result.rows[0]?.value
  return value === null || value === undefined ? null : Edition.parse(value)
}

const n = z.coerce.number().int().min(0)
const Close = z.object({
  near: n,
  close: z.array(z.object({ phrase: z.string(), position: z.int(), url: z.string().nullable() })),
})
// Ranking details with the queries of the rankings pages. Only the website and its domain matter
// here, so the worker can ask for the edition it issues.
export async function ranks(
  tx: Tx,
  { workspaceId, domain }: Pick<RawReadings, 'workspaceId' | 'domain'>,
  period: Window,
  history: Window,
) {
  const s = { site: workspaceId, domain } as Scope
  // A position bought once for another keyword is research and no result of the website.
  const filter = { tracked: true }
  const all = { period, filter, baseline: 'previous' as const }
  const result = await tx.execute(sql`WITH r AS MATERIALIZED (
      ${rowsSql(s, all)})
    SELECT count(*) FILTER (WHERE r.pos BETWEEN 11 AND 20) AS near,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('phrase',c.phrase,'position',c.pos,'url',c.rurl) ORDER BY c.o),'[]') FROM (
        SELECT x.phrase,x.pos,x.rurl,row_number() OVER (ORDER BY x.pos,x.normalized,x.id) AS o
        FROM r x WHERE x.pos BETWEEN 11 AND 20 ORDER BY o LIMIT 10) c) AS close
    FROM r`)
  // Against the start of the period, as winners and losers of the rankings do. Measured for the
  // first time inside it, everything would only be new, so the measurement before counts.
  const since = await movers(tx, s, { ...all, baseline: 'start' })
  const begun = ['up', 'down', 'unchanged', 'lost'].some((status) => since.counts?.[status])
  return {
    ...Close.parse(result.rows[0]),
    baseline: begun ? ('start' as const) : ('previous' as const),
    movers: begun ? since : await movers(tx, s, all),
    cannibal: await cannibalization(tx, s, { ...all, page: 1, pageSize: 25 }),
    serp: await serpOverview(tx, s, all),
    timeline: (await timeline(tx, s, history, filter)).points,
  }
}
export type RawRanks = Awaited<ReturnType<typeof ranks>>
