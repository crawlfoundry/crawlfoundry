import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { PoolSource, PoolState } from '@crawlfoundry/contracts/competitors'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// The competitor pool of a website (competitor_pool.sql). Row security limits
// reads to websites with the keyword module and writes to editors. Evidence
// columns belong to the worker and are never written here.

const n = z.coerce.number().int()
const Row = z.object({
  host: z.string(),
  label: z.string().nullable(),
  state: z.enum(['confirmed', 'suggested', 'hidden']),
  sources: z.array(z.enum(['tracking', 'analysis', 'research', 'manual'])),
  keywords: n,
  shared: n,
  top10: n,
  overlap: n,
  visibility: n,
  seen_day: n.nullable(),
  created_at: n,
  updated_at: n,
  confirmed_at: n.nullable(),
})
export type PoolRow = z.infer<typeof Row>
const columns = sql`host,label,state,sources,keywords,shared,top10,overlap,visibility,seen_day,created_at,
  updated_at,confirmed_at`

const notPlatform = (platforms: readonly string[]) =>
  sql`NOT host=ANY(${sql.param([...platforms])}::text[])
    AND NOT EXISTS(SELECT FROM unnest(${sql.param([...platforms])}::text[]) p WHERE host LIKE '%.'||p)`

// One page of one state. Confirmed hosts in the order they joined, the others
// by their evidence. Platforms never show as suggestions.
export async function list(
  tx: Tx,
  s: Scope,
  state: PoolState,
  page: number,
  pageSize: number,
  platforms: readonly string[],
) {
  const visible = sql`workspace_id=${s.site} AND (state<>'suggested' OR (${notPlatform(platforms)}))`
  const order =
    state === 'confirmed'
      ? sql`confirmed_at,host`
      : sql`shared DESC,keywords DESC,visibility DESC,updated_at DESC,host`
  const rows = await tx.execute(sql`SELECT ${columns} FROM data.competitor
    WHERE ${visible} AND state=${state} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`)
  const counts = await tx.execute(sql`SELECT
      count(*) FILTER (WHERE state='confirmed') AS confirmed,count(*) FILTER (WHERE state='suggested') AS suggested,
      count(*) FILTER (WHERE state='hidden') AS hidden
    FROM data.competitor WHERE ${visible}`)
  return {
    items: z.array(Row).parse(rows.rows),
    counts: z.object({ confirmed: n, suggested: n, hidden: n }).parse(counts.rows[0]),
  }
}

export async function confirmed(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT ${columns} FROM data.competitor
    WHERE workspace_id=${s.site} AND state='confirmed' ORDER BY host`)
  return z.array(Row).parse(result.rows)
}

export async function entry(tx: Tx, s: Scope, host: string, lock = false) {
  const result = await tx.execute(sql`SELECT ${columns} FROM data.competitor
    WHERE workspace_id=${s.site} AND host=${host} ${lock ? sql`FOR UPDATE` : sql.empty()}`)
  return result.rows[0] ? Row.parse(result.rows[0]) : undefined
}

// Titles of a host on the newest saved result pages. Bounded, since every page is
// read as a whole.
export async function titles(tx: Tx, s: Scope, host: string) {
  const result = await tx.execute(sql`SELECT DISTINCT left(item->>'title',200) AS title
    FROM (SELECT items FROM data.rank_serp_page WHERE workspace_id=${s.site}
      ORDER BY observed_at DESC,keyword_id,profile LIMIT 200) page
    CROSS JOIN LATERAL jsonb_array_elements(page.items) item
    WHERE item->>'host' IN (${host},${'www.' + host}) AND item->>'title'<>'' LIMIT 200`)
  return result.rows.map((row) => z.object({ title: z.string() }).parse(row).title)
}

// Every change of the competitors of one website waits for the one before.
export const hold = (tx: Tx, s: Scope) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('cf.competitor'),hashtext(${s.site}::uuid::text))`,
  )

// Puts a host into a state and adds the source. Returns 'limit' when a new
// confirmation finds the pool full. The limit trigger checks again in SQL.
export async function change(
  tx: Tx,
  s: Scope,
  host: string,
  state: PoolState,
  source: PoolSource,
  label: string | null | undefined,
  limit: number,
  expectedUpdatedAt?: number | null,
): Promise<'ok' | 'limit' | 'conflict'> {
  await hold(tx, s)
  const current = await entry(tx, s, host, true)
  if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== (current?.updated_at ?? null))
    return 'conflict'
  if (state === 'confirmed' && current?.state !== 'confirmed') {
    const count = n.parse(
      (
        await tx.execute(
          sql`SELECT count(*) AS n FROM data.competitor WHERE workspace_id=${s.site} AND state='confirmed'`,
        )
      ).rows[0]?.n,
    )
    if (count >= limit) return 'limit'
  }
  const at = Date.now()
  const confirmedAt = state === 'confirmed' ? (current?.confirmed_at ?? at) : null
  if (!current) {
    const inserted =
      await tx.execute(sql`INSERT INTO data.competitor(workspace_id,host,state,sources,label,created_at,updated_at,
        confirmed_at,changed_by)
      VALUES (${s.site},${host},${state},ARRAY[${source}]::text[],${label ?? null},${at},${at},${confirmedAt},${s.actor})
      ON CONFLICT (workspace_id,host) DO NOTHING RETURNING host`)
    return inserted.rows.length ? 'ok' : 'conflict'
  }
  await tx.execute(sql`UPDATE data.competitor SET state=${state},
      sources=CASE WHEN ${source}=ANY(sources) THEN sources ELSE sources||${source}::text END,
      label=${label === undefined ? sql`label` : label},confirmed_at=${confirmedAt},
      updated_at=greatest(updated_at+1,${at}),changed_by=${s.actor}
    WHERE workspace_id=${s.site} AND host=${host}`)
  return 'ok'
}

// Takes a host out of the pool. A host with evidence from tracked result lists
// stays as a suggestion, any other host leaves. False for an unknown host.
export async function remove(tx: Tx, s: Scope, host: string, expectedUpdatedAt?: number) {
  await hold(tx, s)
  if (expectedUpdatedAt !== undefined) {
    const current = await entry(tx, s, host, true)
    if (expectedUpdatedAt !== current?.updated_at) return 'conflict'
  }
  const at = Date.now()
  const kept = await tx.execute(sql`UPDATE data.competitor SET state='suggested',confirmed_at=NULL,
      updated_at=greatest(updated_at+1,${at}),changed_by=${s.actor}
    WHERE workspace_id=${s.site} AND host=${host} AND state<>'suggested' AND keywords>0 RETURNING host`)
  if (kept.rows.length) return true
  const gone = await tx.execute(sql`DELETE FROM data.competitor
    WHERE workspace_id=${s.site} AND host=${host} RETURNING host`)
  return gone.rows.length > 0
}
