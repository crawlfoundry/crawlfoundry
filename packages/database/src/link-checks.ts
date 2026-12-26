import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  LinkCheck,
  LinkCheckRow,
  type LinkChange,
  type LinkCheckReason,
  type LinkCheckState,
} from '@crawlfoundry/contracts/link-checks'
import type { Database, Tx } from './connection.ts'
import type { Scope } from './access.ts'

// The check whether saved links still stand (link_checks.sql). The web server orders and reads it,
// the worker opens the pages without a session: take, continue before every request, finish.

type Order = {
  host: string
  from: string
  to: string
  anchor: string | null
  follow: boolean | null
}
export async function start(tx: Tx, s: Scope, domain: string, day: string, links: Order[]) {
  const result = await tx.execute(
    sql`SELECT data.start_link_check(${s.site},${domain},${day},${JSON.stringify(links)}::jsonb) AS value`,
  )
  return z
    .union([
      z.strictObject({ id: z.uuid() }),
      z.strictObject({ error: z.enum(['conflict', 'limit_reached', 'unavailable', 'not_configured']) }),
    ])
    .parse(result.rows[0]?.value)
}
export async function stop(tx: Tx, s: Scope, id: string) {
  const result = await tx.execute(sql`SELECT data.stop_link_check(${s.site},${id}) AS done`)
  return result.rows[0]?.done === true
}

export async function list(tx: Tx, s: Scope, id: string | null = null) {
  const result =
    await tx.execute(sql`SELECT c.id,c.domain,c.day,c.state,c.created_at::float8 AS "createdAt",
      c.finished_at::float8 AS "finishedAt",
      (SELECT jsonb_build_object('total',count(*),'open',count(*) FILTER (WHERE r.checked_at IS NULL),
        'present',count(*) FILTER (WHERE r.state='present'),'changed',count(*) FILTER (WHERE r.state='changed'),
        'gone',count(*) FILTER (WHERE r.state='gone'),'unreachable',count(*) FILTER (WHERE r.state='unreachable'))
        FROM data.link_check_row r WHERE r.check_id=c.id) AS counts
    FROM data.link_check c WHERE c.workspace_id=${s.site} AND (${id}::uuid IS NULL OR c.id=${id}::uuid)
    ORDER BY c.created_at DESC,c.id LIMIT 20`)
  return z.array(LinkCheck).parse(result.rows)
}
export async function rows(
  tx: Tx,
  id: string,
  { state, limit, skip }: { state?: LinkCheckState | undefined; limit: number; skip: number },
) {
  const result =
    await tx.execute(sql`SELECT count(*) OVER ()::int AS total,r.source,r.target,r.anchor,r.follow,
      CASE WHEN r.checked_at IS NOT NULL THEN r.state END AS state,r.reason,r.status,r.changes,
      r.now_target,r.now_anchor,r.now_follow,r.checked_at::float8 AS checked_at
    FROM data.link_check_row r WHERE r.check_id=${id} AND (${state ?? null}::text IS NULL OR r.state=${state ?? null})
    ORDER BY r.place LIMIT ${limit} OFFSET ${skip}`)
  const total = z.object({ total: z.int() }).safeParse(result.rows[0]).data?.total ?? 0
  return {
    total,
    rows: result.rows.map((row) =>
      LinkCheckRow.parse({
        from: row.source,
        to: row.target,
        state: row.state,
        reason: row.reason,
        status: row.status,
        changes: row.changes,
        anchor: row.anchor,
        follow: row.follow,
        now:
          row.now_target === null
            ? null
            : { to: row.now_target, anchor: row.now_anchor, follow: row.now_follow },
        checkedAt: row.checked_at,
      }),
    ),
  }
}

const Ticket = z.strictObject({
  check: z.uuid(),
  place: z.int().positive(),
  attempt: z.int().positive(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  from: z.string(),
  to: z.string(),
  anchor: z.string().nullable(),
  follow: z.boolean().nullable(),
})
export type Ticket = z.infer<typeof Ticket>
export type Finding = {
  state: LinkCheckState
  reason: LinkCheckReason | null
  status: number | null
  changes: LinkChange[]
  target: string | null
  anchor: string | null
  follow: boolean | null
}
// `at` replaces the clock of the database in tests.
export function take(db: Database, at?: number) {
  return db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT data.take_link_check(${at ?? null}::bigint) AS value`)
    return Ticket.nullable().parse(result.rows[0]?.value)
  })
}
export function active(db: Database, ticket: Ticket) {
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT data.continue_link_check(${ticket.check},${ticket.place}) AS ok`,
    )
    return result.rows[0]?.ok === true
  })
}
export function finish(db: Database, ticket: Ticket, found: Finding, again: boolean, at?: number) {
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT data.finish_link_check(${ticket.check},${ticket.place},${ticket.attempt},${JSON.stringify(found)}::jsonb,${again},${at ?? null}::bigint) AS ok`,
    )
    return result.rows[0]?.ok === true
  })
}
