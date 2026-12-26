import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { normalize } from '@crawlfoundry/contracts/keywords'
import type { LossDetailQuery, LossKind, LossQuery, LossSort } from '@crawlfoundry/contracts/rankings'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { detailed, RawRow, rowsSql } from './rankings.ts'

// The keywords that lost places, from the same rows as the keyword table (rankings.ts, rowsSql):
// its status "down" and "lost". Everything is filtered, counted and sorted here, one page leaves.

const n = z.coerce.number().int()
const LossRow = RawRow.extend({ day: n, bday: n.nullable(), loss: n, twin: z.boolean() })
export type LossRow = z.infer<typeof LossRow>

const kinds: Record<LossKind, SQL> = {
  top10: sql`'leftTop10'=ANY(r.flags)`,
  gone: sql`r.pos IS NULL`,
  drop: sql`r.loss>=10`,
}
// A keyword that is gone counts to the first place nobody looked at.
const lossOf = sql`greatest(coalesce(r.pos,greatest(r.depth,r.bpos)+1)-r.bpos,1)`
const orders: Record<LossSort, string> = { loss: 'loss', phrase: 'normalized', volume: 'volume' }
// Fixed expressions only. Losses of the same size put the more searched keyword first.
const orderBy = (sort: LossSort, desc: boolean, alias: string) =>
  sql.raw(
    `${alias}.${orders[sort]} ${desc ? 'DESC' : 'ASC'} NULLS LAST,${alias}.volume DESC NULLS LAST,${alias}.normalized,${alias}.id`,
  )

type Choice = Omit<LossQuery, 'page' | 'pageSize'>
const fallen = (s: Scope, q: Choice) => {
  const { period, filter, baseline } = q
  return sql`all_rows AS MATERIALIZED (SELECT r.*,count(*) OVER (PARTITION BY r.normalized)>1 AS twin FROM (${rowsSql(s, { period, filter, baseline, withVolume: true })}) r),
    fallen AS MATERIALIZED (SELECT r.*,${lossOf} AS loss FROM all_rows r
      WHERE r.status IN ('down','lost') AND r.bpos IS NOT NULL)`
}
export async function losses(tx: Tx, s: Scope, q: LossQuery) {
  const page = sql`SELECT r.* FROM fallen r WHERE ${q.kind ? kinds[q.kind] : sql`true`}
    ORDER BY ${orderBy(q.sort, q.desc, 'r')} LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`
  const result = await tx.execute(sql`WITH ${fallen(s, q)}
    SELECT (SELECT count(*) FROM all_rows r WHERE r.bpos IS NOT NULL AND r.status IS NOT NULL AND r.status<>'unknown') AS compared,
      (SELECT count(*) FROM all_rows r WHERE r.measurement='unconfirmed') AS unconfirmed,
      (SELECT jsonb_build_object('all',count(*),'top10',count(*) FILTER (WHERE ${kinds.top10}),
        'gone',count(*) FILTER (WHERE ${kinds.gone}),'drop',count(*) FILTER (WHERE ${kinds.drop})) FROM fallen r) AS kinds,
      (SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.ord),'[]') FROM (
        SELECT x.*,row_number() OVER (ORDER BY ${orderBy(q.sort, q.desc, 'x')}) AS ord FROM (${detailed(page, s)}) x) d) AS rows`)
  return z
    .object({
      compared: n,
      unconfirmed: n,
      kinds: z.object({ all: n, top10: n, gone: n, drop: n }),
      rows: z.array(LossRow),
    })
    .parse(result.rows[0])
}

// One keyword of the selection by its words, whatever its change. Of several with the same words
// the one at the asked place, otherwise the one that lost most. twin: the words alone do not name it.
export async function lossRow(
  tx: Tx,
  s: Scope,
  q: Pick<LossQuery, 'period' | 'filter' | 'baseline'>,
  { phrase, place }: Pick<LossDetailQuery, 'phrase' | 'place'>,
) {
  const input = { ...q, filter: { ...q.filter, search: phrase }, withVolume: true }
  const at = place
    ? sql`x.market=${place.market} AND x.language=${place.language}
        AND nullif(x.location,'') IS NOT DISTINCT FROM ${place.location}::text`
    : sql`true`
  const page = sql`SELECT x.*,x.n>1 AS twin FROM (SELECT r.*,count(*) OVER () AS n,
      CASE WHEN r.status IN ('down','lost') AND r.bpos IS NOT NULL THEN ${lossOf} END AS loss
    FROM (${rowsSql(s, input)}) r WHERE r.normalized=${normalize(phrase)}) x
    WHERE ${at} ORDER BY x.loss DESC NULLS LAST,x.tracked DESC,x.id LIMIT 1`
  const result = await tx.execute(sql`SELECT to_jsonb(d) AS value FROM (${detailed(page, s)}) d`)
  return LossRow.extend({ day: n.nullable(), loss: n.nullable() })
    .optional()
    .parse(result.rows[0]?.value)
}
