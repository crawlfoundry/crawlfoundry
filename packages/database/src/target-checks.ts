import { searchPosition } from './search-position.ts'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  bulkKinds,
  checkNumber,
  checkTag,
  nameTag,
  type BulkKind,
  type bulkSorts,
} from '@crawlfoundry/contracts/agent/bulk-checks'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Evaluations of many domains and pages, and the figures they share (target_checks.sql).
const at = z.coerce.number()
const list = (values: readonly string[]) => sql`${sql.param([...values])}::text[]`
// Figures of links belong to no country.
const place = (figure: BulkKind, market: string, language: string) =>
  figure === 'search' ? { market, language } : { market: '', language: '' }

export type TargetValue = { target: string; value: number | null; extra: number | null }
// Worker side, inside the lease of the purchase.
export async function insert(
  tx: Tx,
  site: string,
  order: string,
  {
    figure,
    rows,
    ...where
  }: { figure: BulkKind; market: string; language: string; rows: TargetValue[] },
  now: number,
) {
  const { market, language } = place(figure, where.market, where.language)
  const result =
    await tx.execute(sql`INSERT INTO data.target_value(workspace_id,order_id,figure,target,market,language,measured_at,value,extra)
    SELECT ${site},${order},${figure},r.target,${market},${language},${now},r.value,r.extra
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) r(target text,value numeric,extra bigint)
    ON CONFLICT DO NOTHING`)
  return result.rowCount ?? 0
}
// Targets with a current figure, and when it was measured.
export async function current(
  tx: Tx,
  s: Scope,
  q: { figure: BulkKind; market: string; language: string; targets: string[]; since: number },
) {
  const { market, language } = place(q.figure, q.market, q.language)
  const { rows } = await tx.execute(sql`SELECT target,max(measured_at) AS at FROM data.target_value v
    WHERE v.workspace_id=${s.site} AND v.figure=${q.figure} AND v.market=${market} AND v.language=${language}
      AND v.target=ANY(${list(q.targets)}) AND v.measured_at>=${q.since} GROUP BY target`)
  const found = z.array(z.object({ target: z.string(), at })).parse(rows)
  return new Map(found.map((row) => [row.target, row.at]))
}

// The numbers of an evaluation start with 1 on every website. Its command holds the website.
export async function add(
  tx: Tx,
  s: Scope,
  check: {
    order: string | null
    name: string | null
    market: string
    language: string
    figures: readonly string[]
    targets: readonly string[]
    missing?: number
  },
  now: number,
) {
  const { rows } =
    await tx.execute(sql`INSERT INTO data.target_check(workspace_id,number,order_id,name,market,language,figures,targets,missing,created_at)
    SELECT ${s.site},data.next_target_check(${s.site}),${check.order},${check.name},${check.market},${check.language},
      ${list(check.figures)},${list(check.targets)},${check.missing ?? 0},${now} RETURNING number`)
  return z.object({ number: z.int() }).parse(rows[0]).number
}

const Check = z.object({
  number: z.int(),
  name: z.string().nullable(),
  // Of the purchase. Null: nothing was bought for it.
  order: z.string().nullable(),
  // Figures that were neither there nor bought.
  missing: z.int(),
  targets: z.int(),
  figures: z.array(z.enum(bulkKinds)),
  market: z.string(),
  language: z.string(),
  at,
})
export type CheckRow = z.infer<typeof Check>
const columns = sql`c.number,c.name,c.missing,
  (SELECT t.state FROM data.discovery_task t WHERE t.workspace_id=c.workspace_id AND t.id=c.order_id) AS "order",
  cardinality(c.targets) AS targets,c.figures,c.market,c.language,c.created_at AS at`
export async function checks(tx: Tx, s: Scope, { limit, offset }: { limit: number; offset: number }) {
  const { rows } = await tx.execute(sql`SELECT ${columns} FROM data.target_check c
    WHERE c.workspace_id=${s.site} ORDER BY c.number DESC LIMIT ${limit} OFFSET ${offset}`)
  const all = await tx.execute(
    sql`SELECT count(*)::int AS total FROM data.target_check c WHERE c.workspace_id=${s.site}`,
  )
  return {
    rows: z.array(Check).parse(rows),
    total: z.object({ total: z.int() }).parse(all.rows[0]).total,
  }
}
export async function byNumber(tx: Tx, s: Scope, number: number) {
  const { rows } = await tx.execute(
    sql`SELECT ${columns} FROM data.target_check c WHERE c.workspace_id=${s.site} AND c.number=${number}`,
  )
  return Check.optional().parse(rows[0])
}

// Every target with its figures as this evaluation saw them: those of its own purchase first, then
// the newest that were there or on their way when it was made.
const onTheWay = 3_600_000
const figures = {
  traffic: 'search',
  keywords: 'search',
  authority: 'authority',
  referringDomains: 'domains',
  backlinks: 'links',
  spamScore: 'spam',
} as const satisfies Record<string, BulkKind>
type Column = keyof typeof figures
const names = Object.keys(figures) as Column[]
const pick = (name: Column) => sql`max(v.${sql.identifier(name === 'keywords' ? 'extra' : 'value')})
  FILTER (WHERE v.figure=${figures[name]})::float8 AS ${sql.identifier(name)}`
const joined = (parts: SQL[]) => sql.join(parts, sql`,`)
const resolved = (s: Scope, number: number) => sql`WITH c AS (
    SELECT * FROM data.target_check x WHERE x.workspace_id=${s.site} AND x.number=${number}
  ), t AS (SELECT u.target,u.place::int AS place FROM c CROSS JOIN LATERAL unnest(c.targets) WITH ORDINALITY u(target,place)
  ), v AS (
    SELECT DISTINCT ON (x.target,x.figure) x.target,x.figure,x.value,x.extra,x.measured_at
    FROM c JOIN data.target_value x ON x.workspace_id=c.workspace_id AND x.target=ANY(c.targets) AND x.figure=ANY(c.figures)
      AND (x.figure<>'search' OR (x.market=c.market AND x.language=c.language))
      AND (x.order_id=c.order_id OR x.measured_at<=c.created_at+${onTheWay})
    ORDER BY x.target,x.figure,(x.order_id IS NOT DISTINCT FROM c.order_id) DESC,x.measured_at DESC
  ), rows AS (
    SELECT t.target,t.place,CASE WHEN t.target ~ '^https?://' THEN 'page' ELSE 'domain' END AS kind,
      ${joined(names.map(pick))},min(v.measured_at) AS at
    FROM t LEFT JOIN v ON v.target=t.target GROUP BY t.target,t.place)`

const number = z.number().nullable()
const Values = z.object({
  traffic: number,
  keywords: number,
  authority: number,
  referringDomains: number,
  backlinks: number,
  spamScore: number,
})
export type TargetFigures = z.infer<typeof Values>
const Row = Values.extend({
  target: z.string(),
  kind: z.enum(['domain', 'page']),
  at: at.nullable(),
})
export type TargetRow = z.infer<typeof Row>
export type TargetFilter = {
  q?: string | undefined
  kind?: 'domain' | 'page' | undefined
  minAuthority?: number | undefined
  minTraffic?: number | undefined
  maxSpam?: number | undefined
}
const matching = ({ q, kind, minAuthority, minTraffic, maxSpam }: TargetFilter) =>
  joinedBy([
    q === undefined ? null : sql`${searchPosition(sql`r.target`, q)}>0`,
    kind && sql`r.kind=${kind}`,
    minAuthority === undefined ? null : sql`r.authority>=${minAuthority}`,
    minTraffic === undefined ? null : sql`r.traffic>=${minTraffic}`,
    maxSpam === undefined ? null : sql`r."spamScore"<=${maxSpam}`,
  ])
const column = (by: (typeof bulkSorts)[number]) =>
  sql`r.${sql.identifier(by === 'measuredAt' ? 'at' : by)}`
export async function targets(
  tx: Tx,
  s: Scope,
  check: number,
  filter: TargetFilter,
  {
    sort,
    limit,
    offset,
  }: {
    sort: { by: (typeof bulkSorts)[number]; desc: boolean } | null
    limit: number
    offset: number
  },
) {
  const where = matching(filter)
  const order = sort
    ? sql`${column(sort.by)} ${sort.desc ? sql`DESC` : sql`ASC`} NULLS LAST,r.place`
    : sql`r.place`
  const { rows } =
    await tx.execute(sql`${resolved(s, check)} SELECT r.*,count(*) OVER ()::int AS total FROM rows r
    WHERE ${where} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`)
  const found = z.array(Row).parse(rows)
  const Total = z.object({ total: z.int() })
  if (rows[0] || !offset) return { total: Total.optional().parse(rows[0])?.total ?? 0, rows: found }
  const all = await tx.execute(
    sql`${resolved(s, check)} SELECT count(*)::int AS total FROM rows r WHERE ${where}`,
  )
  return { total: Total.parse(all.rows[0]).total, rows: found }
}
const joinedBy = (parts: (SQL | null | undefined)[]) =>
  sql.join([sql`true`, ...parts.filter((part): part is SQL => !!part)], sql` AND `)
// The middle value of every figure over the whole evaluation.
export async function medians(tx: Tx, s: Scope, check: number) {
  const middle = (name: Column) =>
    sql`percentile_cont(0.5) WITHIN GROUP (ORDER BY r.${sql.identifier(name)}) AS ${sql.identifier(name)}`
  const { rows } = await tx.execute(
    sql`${resolved(s, check)} SELECT ${joined(names.map(middle))} FROM rows r`,
  )
  return Values.parse(rows[0])
}

// Every target of all evaluations once, with the newest value of each figure and the lists it
// belongs to. Its visitors are those of the country it was asked for last.
const listed = sql`CASE WHEN c.name IS NULL THEN ${checkTag}||'#'||c.number
  WHEN c.name ~ ${checkNumber.source} THEN ${nameTag}||c.name ELSE c.name END`
const everything = (s: Scope) => sql`WITH u AS MATERIALIZED (
    SELECT x.target,c.number,${listed} AS list,c.market,c.language,
      EXISTS(SELECT FROM data.discovery_task d WHERE d.workspace_id=c.workspace_id AND d.id=c.order_id
        AND d.state IN ('queued','running')) AS waiting
    FROM data.target_check c CROSS JOIN LATERAL unnest(c.targets) x(target) WHERE c.workspace_id=${s.site}
  ), t AS MATERIALIZED (
    SELECT u.target,array_agg(DISTINCT u.list ORDER BY u.list) AS lists,bool_or(u.waiting) AS waiting,
      (array_agg(u.market ORDER BY u.number DESC))[1] AS market,(array_agg(u.language ORDER BY u.number DESC))[1] AS language
    FROM u GROUP BY u.target
  ), v AS (
    SELECT DISTINCT ON (x.target,x.figure) x.target,x.figure,x.value,x.extra,x.measured_at
    FROM t JOIN data.target_value x ON x.workspace_id=${s.site} AND x.target=t.target
      AND (x.figure<>'search' OR (x.market=t.market AND x.language=t.language))
    ORDER BY x.target,x.figure,x.measured_at DESC
  ), rows AS (
    SELECT t.target,t.lists,t.waiting,t.market,t.language,CASE WHEN t.target ~ '^https?://' THEN 'page' ELSE 'domain' END AS kind,
      ${joined(names.map(pick))},min(v.measured_at) AS at,
      EXISTS(SELECT FROM data.link_mark m WHERE m.workspace_id=${s.site} AND m.flag='important' AND m.domain=t.target) AS marked
    FROM t LEFT JOIN v ON v.target=t.target GROUP BY t.target,t.lists,t.waiting,t.market,t.language)`
const Checked = Row.extend({
  lists: z.array(z.string()),
  // One of its evaluations is still on its way.
  waiting: z.boolean(),
  market: z.string(),
  language: z.string(),
  marked: z.boolean(),
})
export type CheckedRow = z.infer<typeof Checked>
export async function checked(
  tx: Tx,
  s: Scope,
  { list: name, ...filter }: TargetFilter & { list?: string | undefined },
  {
    sort: { by, desc },
    limit,
    offset,
  }: {
    sort: { by: (typeof bulkSorts)[number] | 'list'; desc: boolean }
    limit: number
    offset: number
  },
) {
  const where = joinedBy([matching(filter), name === undefined ? null : sql`${name}=ANY(r.lists)`])
  const { rows } = await tx.execute(sql`${everything(s)} SELECT r.*,count(*) OVER ()::int AS total,
      max(r.at) OVER ()::float8 AS newest FROM rows r
    WHERE ${where} ORDER BY ${by === 'list' ? sql`r.lists` : column(by)} ${desc ? sql`DESC` : sql`ASC`} NULLS LAST,r.target LIMIT ${limit} OFFSET ${offset}`)
  const found = z.array(Checked).parse(rows)
  const Total = z.object({ total: z.int(), newest: at.nullable() })
  const none = { total: 0, newest: null }
  if (rows[0] || !offset) return { ...(Total.optional().parse(rows[0]) ?? none), rows: found }
  const all =
    await tx.execute(sql`${everything(s)} SELECT count(*)::int AS total,max(r.at)::float8 AS newest
    FROM rows r WHERE ${where}`)
  return { ...Total.parse(all.rows[0]), rows: found }
}
const List = z.object({
  name: z.string(),
  targets: z.int(),
  // What its newest evaluation asked for.
  figures: z.array(z.enum(bulkKinds)),
  market: z.string(),
  language: z.string(),
})
export type CheckList = z.infer<typeof List>
// Newest first, and how many targets there are without counting one twice.
export async function lists(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`WITH u AS (
      SELECT c.number,${listed} AS name,x.target FROM data.target_check c CROSS JOIN LATERAL unnest(c.targets) x(target)
      WHERE c.workspace_id=${s.site}
    ), g AS (
      SELECT name,count(DISTINCT target)::int AS targets,max(number) AS newest
      FROM u GROUP BY name)
    SELECT g.name,g.targets,c.figures,c.market,c.language FROM g
    JOIN data.target_check c ON c.workspace_id=${s.site} AND c.number=g.newest ORDER BY c.number DESC`)
  const all = await tx.execute(sql`SELECT count(DISTINCT x.target)::int AS total
    FROM data.target_check c CROSS JOIN LATERAL unnest(c.targets) x(target) WHERE c.workspace_id=${s.site}`)
  return {
    lists: z.array(List).parse(rows),
    total: z.object({ total: z.int() }).parse(all.rows[0]).total,
  }
}
// The checks of one list.
export async function ofList(tx: Tx, s: Scope, name: string) {
  const { rows } = await tx.execute(
    sql`SELECT c.number FROM data.target_check c WHERE c.workspace_id=${s.site} AND ${listed}=${name}`,
  )
  return z
    .array(z.object({ number: z.int() }))
    .parse(rows)
    .map(({ number }) => number)
}
// The oldest newest figure of each of these targets.
export async function measured(tx: Tx, s: Scope, targets: readonly string[]) {
  const { rows } = await tx.execute(sql`SELECT target,min(at) AS at FROM (
      SELECT target,figure,max(measured_at) AS at FROM data.target_value
      WHERE workspace_id=${s.site} AND target=ANY(${list(targets)}) GROUP BY target,figure) v GROUP BY target`)
  const found = z.array(z.object({ target: z.string(), at })).parse(rows)
  return new Map(found.map((row) => [row.target, row.at]))
}
// Domains on stored result pages with the number of phrases they were found for: pages that were
// looked up, and the measurements of saved keywords.
export async function resultDomains(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`WITH pages AS (
      SELECT l.normalized AS phrase,l.value FROM data.serp_lookup l
      WHERE l.workspace_id=${s.site} AND l.kind='page' AND l.value IS NOT NULL
      UNION ALL
      SELECT k.normalized,r.value FROM data.keyword_reading r
      JOIN data.keyword k ON k.workspace_id=r.workspace_id AND k.id=r.keyword_id
      WHERE r.workspace_id=${s.site} AND r.kind='serp' AND r.source='provider' AND r.value IS NOT NULL)
    SELECT regexp_replace(lower(substring(x->>'url' from '^https?://([^/:?#]+)')),'^www\.','') AS domain,
      count(DISTINCT p.phrase)::int AS count
    FROM pages p CROSS JOIN LATERAL jsonb_array_elements(
      CASE jsonb_typeof(p.value->'results') WHEN 'array' THEN p.value->'results' ELSE '[]' END) x
    WHERE jsonb_typeof(x->'organic')='number' AND x->>'url' ~ '^https?://[^/:?#]+'
    GROUP BY 1 ORDER BY 2 DESC,1 LIMIT 5000`)
  return z.array(z.object({ domain: z.string(), count: z.int() })).parse(rows)
}
