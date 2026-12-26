import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ComparedPage,
  ComparisonId,
  ComparisonState,
  type ComparedFacts,
} from '@crawlfoundry/contracts/site-comparison'
import type { LinkCheckReason } from '@crawlfoundry/contracts/link-checks'
import type { Scope } from './access.ts'
import { StorageError, type Database, type Tx } from './connection.ts'

// Pages of the website beside pages of its competitors (site_comparisons.sql). The web server
// orders and reads it, the worker opens the pages: take, continue before every request, finish.

export async function start(tx: Tx, s: Scope, pages: { host: string; url: string }[]) {
  const { rows } = await tx.execute(
    sql`SELECT data.start_site_comparison(${s.site},${JSON.stringify(pages)}::jsonb) AS value`,
  )
  return z
    .union([
      z.strictObject({ id: ComparisonId, known: z.boolean() }),
      z.strictObject({
        error: z.enum(['no_competitor', 'unavailable', 'not_configured', 'limit_reached']),
      }),
    ])
    .parse(rows[0]?.value)
}

const at = z.int().min(0)
const Stored = z.strictObject({
  mayRun: z.boolean(),
  ready: z.boolean(),
  // The website first, then its competitors.
  hosts: z.array(z.strictObject({ host: z.string(), own: z.boolean() })),
  comparison: z
    .strictObject({
      ...{ id: ComparisonId, state: ComparisonState, startedAt: at, finishedAt: at.nullable() },
      pages: z.array(ComparedPage.extend({ host: z.string(), url: z.string() })),
    })
    .nullable(),
})
// The newest one when no id is given.
export async function read(tx: Tx, s: Scope, id: string | null) {
  const { rows } = await tx.execute(
    sql`SELECT data.read_site_comparison(${s.site},${id}::uuid) AS value`,
  )
  const found = Stored.nullable().parse(rows[0]?.value ?? null)
  if (!found) throw new StorageError('forbidden')
  return found
}

// Addresses of these websites in the saved results of the last 90 days, those with the most
// keywords first. Row security leaves out what this person or program may not see.
export async function ranked(tx: Tx, s: Scope, hosts: string[], day: number) {
  const { rows } = await tx.execute(
    sql`SELECT url FROM (SELECT h.url,count(DISTINCT h.keyword_id) AS n,min(h.organic) AS best,
          row_number() OVER (PARTITION BY h.host ORDER BY count(DISTINCT h.keyword_id) DESC,min(h.organic),h.url) AS place
        FROM data.rank_hit h WHERE h.workspace_id=${s.site} AND h.host=ANY(${sql.param(hosts)}::text[])
          AND h.organic IS NOT NULL AND NOT h.cut AND h.day>=${day - 90}
        GROUP BY h.host,h.url) x WHERE place<=100 ORDER BY n DESC,best,url`,
  )
  return z.array(z.object({ url: z.string() })).parse(rows)
}

const Ticket = z.strictObject({
  comparison: ComparisonId,
  place: z.int().min(0),
  attempt: z.int().positive(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  url: z.string(),
  home: z.boolean(),
})
export type ComparisonTicket = z.infer<typeof Ticket>
export type ComparedFinding = {
  reason: LinkCheckReason | null
  status: number | null
  facts: ComparedFacts | null
  // Only of a start page: addresses of its own website.
  links?: string[]
}
// `at` replaces the clock of the database in tests.
export const take = (db: Database, at?: number) =>
  db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT data.take_site_comparison(${at ?? null}::bigint) AS value`,
    )
    return Ticket.nullable().parse(rows[0]?.value ?? null)
  })
export const active = (db: Database, { comparison, place }: ComparisonTicket) =>
  db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT data.continue_site_comparison(${comparison},${place}) AS ok`,
    )
    return rows[0]?.ok === true
  })
export const finish = (
  db: Database,
  { comparison, place, attempt }: ComparisonTicket,
  found: ComparedFinding,
  again: boolean,
  at?: number,
) =>
  db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT data.finish_site_comparison(${comparison},${place},${attempt},${JSON.stringify(found)}::jsonb,
        ${again},${at ?? null}::bigint) AS ok`,
    )
    return rows[0]?.ok === true
  })
