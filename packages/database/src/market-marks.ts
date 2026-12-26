import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { LinkFlag } from '@crawlfoundry/contracts/backlinks'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// What people decided about rows of the market views (market_insights.sql): marks on linking
// domains and keyword gaps they hid. Row security limits both to the module of the website.

const texts = (values: readonly string[]) => sql`${sql.param([...values])}::text[]`
const Mark = z.object({
  domain: z.string(),
  flag: z.enum(['important', 'ignored']).nullable(),
  note: z.string().nullable(),
  changed_at: z.coerce.number(),
})
export async function linkMarks(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT domain,flag,note,changed_at FROM data.link_mark
    WHERE workspace_id=${s.site} ORDER BY changed_at DESC,domain`)
  return z
    .array(Mark)
    .parse(result.rows)
    .map(({ changed_at: changedAt, ...mark }) => ({ ...mark, changedAt }))
}

// A mark with neither flag nor note leaves. False when the website would hold too many.
export async function markLinks(
  tx: Tx,
  s: Scope,
  domains: readonly string[],
  change: { flag?: LinkFlag | null | undefined; note?: string | null | undefined },
  limit: number,
) {
  const { flag, note } = change
  await tx.execute(sql`INSERT INTO data.link_mark(workspace_id,domain,flag,note,changed_at,changed_by)
    SELECT ${s.site},name,${flag ?? null},${note ?? null},${Date.now()},${s.actor} FROM unnest(${texts(domains)}) name
    WHERE ${flag ?? null}::text IS NOT NULL OR ${note ?? null}::text IS NOT NULL
      OR EXISTS(SELECT FROM data.link_mark m WHERE m.workspace_id=${s.site} AND m.domain=name)
    ON CONFLICT (workspace_id,domain) DO UPDATE SET
      flag=${flag === undefined ? sql`link_mark.flag` : sql`excluded.flag`},
      note=${note === undefined ? sql`link_mark.note` : sql`excluded.note`},
      changed_at=excluded.changed_at,changed_by=excluded.changed_by`)
  await tx.execute(sql`DELETE FROM data.link_mark
    WHERE workspace_id=${s.site} AND flag IS NULL AND note IS NULL`)
  const count = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.link_mark WHERE workspace_id=${s.site}`,
  )
  return z.int().parse(count.rows[0]?.n) <= limit
}

export async function hiddenGaps(tx: Tx, s: Scope) {
  const result = await tx.execute(
    sql`SELECT phrase FROM data.keyword_gap_hidden WHERE workspace_id=${s.site}`,
  )
  return new Set(result.rows.map((row) => z.object({ phrase: z.string() }).parse(row).phrase))
}
// The number of keywords that were not hidden before, or null when it would be too many.
export async function hideGaps(tx: Tx, s: Scope, phrases: readonly string[], limit: number) {
  const done =
    await tx.execute(sql`INSERT INTO data.keyword_gap_hidden(workspace_id,phrase,hidden_at,hidden_by)
    SELECT DISTINCT ${s.site}::uuid,lower(phrase),${Date.now()}::bigint,${s.actor} FROM unnest(${texts(phrases)}) phrase
    ON CONFLICT DO NOTHING RETURNING 1`)
  const count = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.keyword_gap_hidden WHERE workspace_id=${s.site}`,
  )
  return z.int().parse(count.rows[0]?.n) <= limit ? done.rows.length : null
}
export async function showGaps(tx: Tx, s: Scope, phrases: readonly string[]) {
  const done = await tx.execute(sql`DELETE FROM data.keyword_gap_hidden
    WHERE workspace_id=${s.site} AND phrase IN (SELECT lower(p) FROM unnest(${texts(phrases)}) p) RETURNING 1`)
  return done.rows.length
}

// Makes a task of each keyword only competitors rank for, from the newest saved comparison
// of this website. known counts those that were a task already, decided ones included.
export async function gapTasks(
  tx: Tx,
  s: Scope,
  market: string,
  rivals: readonly string[],
  phrases: readonly string[],
) {
  const result = await tx.execute(
    sql`SELECT created,known FROM data.keyword_gap_tasks(${s.site},${market},${texts(rivals)},${texts(phrases)})`,
  )
  return z.object({ created: z.int(), known: z.int() }).parse(result.rows[0])
}
