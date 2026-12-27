import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  Season,
  SeasonAdvice,
  TrendMonth,
  type TrendFilter,
  type TrendsInput,
} from '@crawlfoundry/contracts/agent/search-trends'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Monthly searches since 2019 with their season (search_trends.sql).
const at = z.coerce.number()
export type Course = {
  phrase: string
  normalized: string
  months: TrendMonth[]
  average: number | null
  yearChange: number | null
  season: Season
  strong: number[]
  index: number[]
  starts: number | null
  peak: number | null
  ends: number | null
}
// Worker side, inside the lease of the purchase.
export async function insert(
  tx: Tx,
  site: string,
  order: string,
  { market, language, rows }: { market: string; language: string; rows: Course[] },
  now: number,
) {
  const result =
    await tx.execute(sql`INSERT INTO data.search_trend(workspace_id,order_id,phrase,normalized,market,language,measured_at,
      months,average,year_change,season,strong,index,starts,peak,ends)
    SELECT ${site},${order},r.phrase,r.normalized,${market},${language},${now},r.months,r.average,r."yearChange",r.season,
      ARRAY(SELECT m::smallint FROM jsonb_array_elements_text(r.strong) m),
      ARRAY(SELECT m::smallint FROM jsonb_array_elements_text(r.index) m),r.starts,r.peak,r.ends
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) r(phrase text,normalized text,months jsonb,average bigint,
      "yearChange" numeric,season text,strong jsonb,index jsonb,starts smallint,peak smallint,ends smallint)
    ON CONFLICT ON CONSTRAINT search_trend_measured DO NOTHING`)
  return result.rowCount ?? 0
}
export async function current(
  tx: Tx,
  s: Scope,
  q: { market: string; language: string; keys: string[]; since: number },
) {
  const { rows } =
    await tx.execute(sql`SELECT t.normalized AS key,max(t.measured_at) AS at FROM data.search_trend t
    WHERE t.workspace_id=${s.site} AND t.normalized=ANY(${sql.param(q.keys)}::text[])
      AND t.market=${q.market} AND t.language=${q.language} AND t.measured_at>=${q.since} GROUP BY 1`)
  const found = z.array(z.object({ key: z.string(), at })).parse(rows)
  return new Map(found.map((row) => [row.key, row.at]))
}

const month = z.int().nullable()
const Row = z.object({
  id: z.uuid(),
  phrase: z.string(),
  market: z.string(),
  language: z.string(),
  at,
  average: z.coerce.number().nullable(),
  averageMonths: z.int(),
  seasonGap: z.boolean(),
  monthCount: z.int(),
  yearChange: z.coerce.number().nullable(),
  season: Season,
  strong: z.array(z.int()),
  starts: month,
  peak: month,
  ends: month,
  advice: SeasonAdvice.nullable(),
  soon: z.boolean(),
  keywordId: z.uuid().nullable(),
})
export type TrendRow = z.infer<typeof Row>
const ListRow = Row.extend({ index: z.array(z.int()) })
export type ListedTrend = z.infer<typeof ListRow>
const columns = sql`t.id,t.phrase,t.market,t.language,t.measured_at AS at,t.average,t.year_change AS "yearChange",
  jsonb_array_length(t.months) AS "monthCount",
  (SELECT count(*)::int FROM jsonb_array_elements(t.months) m
    WHERE ((m->>'month')||'-01')::date > ((t.months -> -1 ->> 'month')||'-01')::date - interval '12 months') AS "averageMonths",
  coalesce(((t.months -> (-least(24,jsonb_array_length(t.months))) ->> 'month')||'-01')::date <
    ((t.months -> -1 ->> 'month')||'-01')::date - (least(24,jsonb_array_length(t.months))-1)*interval '1 month',false) AS "seasonGap",
  t.season,t.strong,t.starts,t.peak,t.ends,t.advice,t.soon,(SELECT k.id FROM data.keyword k
    WHERE k.workspace_id=t.workspace_id AND k.normalized=t.normalized AND k.market=t.market AND k.language=t.language
    ORDER BY k.tracked DESC,k.location,k.created_at,k.id LIMIT 1) AS "keywordId"`
// From here on a phrase counts as growing, in percent against the year before.
const growth = 5
// Months from now until a season begins. While it lasts it counts as begun.
export const prepareMonths = 3
const until = (now: number) => sql`((t.starts-${now}+12)%12)`
const advised = (now: number) => sql`CASE t.season WHEN 'unknown' THEN NULL WHEN 'none' THEN 'any_time'
  ELSE CASE WHEN (${now}-t.starts+12)%12<=(t.ends-t.starts+12)%12 THEN 'in_season'
    WHEN ${until(now)}<=${prepareMonths} THEN 'prepare' ELSE 'wait' END END`
// To prepare now or from next month on.
const due = (now: number) =>
  sql`coalesce(${advised(now)} IN ('prepare','wait') AND ${until(now)}<=${prepareMonths + 1},false)`
const judged = (now: number) => sql`${advised(now)} AS advice,${due(now)} AS soon`
// The newest measurement of every phrase and place.
const newest = (s: Scope, now: number) => sql`(SELECT t.*,${judged(now)} FROM (
    SELECT DISTINCT ON (x.normalized,x.market,x.language) x.* FROM data.search_trend x WHERE x.workspace_id=${s.site}
    ORDER BY x.normalized,x.market,x.language,x.measured_at DESC) t) t`
const sorts = {
  phrase: () => sql`t.phrase`,
  average: () => sql`t.average`,
  yearChange: () => sql`t.year_change`,
  prepareFrom: until,
  // Running seasons, then by their beginning. Phrases without a season come after them.
  urgency: (now) =>
    sql`CASE t.advice WHEN 'in_season' THEN -1 WHEN 'any_time' THEN 12 ELSE ${until(now)} END`,
  measuredAt: () => sql`t.measured_at`,
} satisfies Record<string, (now: number) => ReturnType<typeof sql>>
export async function list(
  tx: Tx,
  s: Scope,
  { q, market, language, season, advice, peakMonth, soon, growing }: TrendFilter,
  {
    sort = '-average',
    // The current calendar month, 1 to 12.
    now,
    limit,
    offset,
  }: { sort?: TrendsInput['sort']; now: number; limit: number; offset: number },
) {
  const given = <T extends string>(value: T | undefined) => sql`${value ?? null}::text`
  const base = sql`FROM ${newest(s, now)} WHERE (${given(q)} IS NULL OR strpos(t.normalized,${given(q)})>0)
    AND t.market=coalesce(${given(market)},t.market) AND t.language=coalesce(${given(language)},t.language)
    AND t.season=coalesce(${given(season)},t.season)
    AND (${peakMonth ?? null}::int IS NULL OR t.peak=${peakMonth ?? null}::int)`
  const grows = sql`coalesce(t.year_change>=${growth},false)`
  const chosen = sql`(${given(advice)} IS NULL OR coalesce(t.advice=${given(advice)},false))
    AND (${soon ?? null}::boolean IS NOT TRUE OR t.soon)
    AND (${growing ?? null}::boolean IS NOT TRUE OR ${grows})`
  const desc = sort.startsWith('-')
  const by = sorts[(desc ? sort.slice(1) : sort) as keyof typeof sorts](now)
  const { rows } = await tx.execute(sql`SELECT ${columns},t.index ${base} AND ${chosen}
    ORDER BY ${by} ${desc ? sql`DESC` : sql`ASC`} NULLS LAST,t.phrase,t.id LIMIT ${limit} OFFSET ${offset}`)
  const all =
    await tx.execute(sql`SELECT count(*) FILTER (WHERE ${chosen})::int AS total,count(*)::int AS "all",
    count(*) FILTER (WHERE t.soon)::int AS soon,count(*) FILTER (WHERE ${grows})::int AS growing,
    min(t.measured_at) FILTER (WHERE ${chosen}) AS "oldestAt",
    max(t.measured_at) FILTER (WHERE ${chosen}) AS "measuredAt",
    min(t.months -> -1 ->> 'month') FILTER (WHERE ${chosen}) AS "oldestThrough",
    max(t.months -> -1 ->> 'month') FILTER (WHERE ${chosen}) AS through,
    coalesce(jsonb_agg(DISTINCT jsonb_build_object('market',t.market,'language',t.language)),'[]') AS places ${base}`)
  return { rows: z.array(ListRow).parse(rows), ...Summary.parse(all.rows[0]) }
}
const Summary = z.object({
  total: z.int(),
  all: z.int(),
  soon: z.int(),
  growing: z.int(),
  oldestAt: at.nullable(),
  oldestThrough: z.string().nullable(),
  measuredAt: at.nullable(),
  through: z.string().nullable(),
  places: z.array(z.object({ market: z.string(), language: z.string() })),
})
const Whole = ListRow.extend({ months: z.array(TrendMonth) })
export type WholeTrend = z.infer<typeof Whole>
export async function get(tx: Tx, s: Scope, id: string, now: number) {
  const { rows } = await tx.execute(sql`SELECT ${columns},t.months,t.index
    FROM (SELECT t.*,${judged(now)} FROM data.search_trend t WHERE t.workspace_id=${s.site} AND t.id=${id}) t`)
  return Whole.optional().parse(rows[0])
}
