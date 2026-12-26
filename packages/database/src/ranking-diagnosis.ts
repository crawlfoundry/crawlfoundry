import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { normalize } from '@crawlfoundry/contracts/keywords'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { keywordCte, ownSql, stateCtes } from './ranking-selection.ts'

// Stored evidence around a day for rankings.diagnose. Days are UTC day numbers.

const n = z.coerce.number().int()
const list = (values: readonly unknown[], type: string) => sql`${sql.param(values)}::${sql.raw(type)}[]`

// The keywords a page of the website ranked for in a range, most measurements first.
export async function pageKeywords(tx: Tx, s: Scope, url: string, from: number, to: number) {
  const result = await tx.execute(sql`SELECT p.keyword_id AS id FROM data.rank_point p
    WHERE p.workspace_id=${s.site} AND p.day BETWEEN ${from} AND ${to} AND data.rank_page(p.url)=data.rank_page(${url})
    GROUP BY 1 ORDER BY count(*) DESC,1 LIMIT 100`)
  return z
    .array(z.object({ id: z.uuid() }))
    .parse(result.rows)
    .map(({ id }) => id)
}

// The saved keywords with these words, watched ones first.
export async function phraseKeywords(tx: Tx, s: Scope, phrase: string) {
  const result = await tx.execute(sql`SELECT k.id FROM data.keyword k
    WHERE k.workspace_id=${s.site} AND k.normalized=${normalize(phrase)} ORDER BY k.tracked DESC,k.id LIMIT 100`)
  return z
    .array(z.object({ id: z.uuid() }))
    .parse(result.rows)
    .map(({ id }) => id)
}

export type Fall = { day: number; before: number }
type Span = { id: string; from: number; to: number; least?: number }
// The day on which keywords lost most places against the measurement before, and the day of that
// one. A place that came back later is no loss. each: a day of its own for every keyword.
async function falls(tx: Tx, s: Scope, asked: readonly Span[], each: boolean) {
  if (!asked.length) return []
  const column = (value: (item: Span) => number) => list(asked.map(value), 'integer')
  const result = await tx.execute(sql`WITH p AS (
      SELECT DISTINCT ON (p.keyword_id,p.day) p.keyword_id,p.day,p."position" AS pos,coalesce(p."position",p.depth+1) AS place,q.least
      FROM data.rank_point p JOIN unnest(${list(
        asked.map(({ id }) => id),
        'uuid',
      )},${column((q) => q.from)},${column((q) => q.to)},
        ${column((q) => q.least ?? q.from)}) q(id,a,b,least) ON q.id=p.keyword_id
      WHERE p.workspace_id=${s.site} AND p.day BETWEEN q.a AND q.b
      ORDER BY p.keyword_id,p.day,p.observed_at DESC,p.profile DESC),
      step AS (SELECT *,lag(pos) OVER k AS was,lag(day) OVER k AS last,min(place) OVER (k ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING) AS later
        FROM p WINDOW k AS (PARTITION BY keyword_id ORDER BY day)),
      fall AS (SELECT ${each ? sql`keyword_id` : sql`NULL::uuid`} AS id,day,min(last) AS before,sum(place-was) AS places FROM step
        WHERE was<later AND day>=least GROUP BY 1,2)
    SELECT DISTINCT ON (id) id,day,before FROM fall ORDER BY id,places DESC,day DESC`)
  return z.array(z.object({ id: z.uuid().nullable(), day: n, before: n })).parse(result.rows)
}
export async function lossDay(tx: Tx, s: Scope, ids: string[], span: Omit<Span, 'id'>) {
  const [found] = await falls(
    tx,
    s,
    ids.map((id) => ({ id, ...span })),
    false,
  )
  return found as Fall | undefined
}
export const lossDays = async (tx: Tx, s: Scope, asked: readonly Span[]) =>
  new Map<string, Fall>((await falls(tx, s, asked, true)).map((found) => [found.id!, found]))
// Whether one of the keywords was measured on two days, the later one since `least`.
export async function measuredTwice(tx: Tx, s: Scope, ids: string[], span: Omit<Span, 'id'>) {
  const result = await tx.execute(sql`SELECT EXISTS(SELECT FROM data.rank_point p
    WHERE p.workspace_id=${s.site} AND p.keyword_id=ANY(${list(ids, 'uuid')}) AND p.day BETWEEN ${span.from} AND ${span.to}
    GROUP BY p.keyword_id HAVING count(DISTINCT p.day)>1 AND max(p.day)>=${span.least ?? span.from}) AS found`)
  return z.boolean().parse(result.rows[0]?.found)
}

const Side = z
  .object({
    day: n,
    profile: z.string(),
    pos: n.nullable(),
    depth: n,
    url: z.string().nullable(),
    results: n,
    own_urls: n.nullable(),
    // Bits of data.rank_serp_names(). JSON numbers lose the high ones, so as text.
    serp: z.coerce.bigint().nullable(),
  })
  .nullable()
const Around = z.object({
  id: z.uuid(),
  phrase: z.string(),
  normalized: z.string(),
  target_page: z.string().nullable(),
  before: Side,
  after: Side,
  doubtful: z.boolean(),
})
export type Around = z.infer<typeof Around>
export type Moment = { id: string; day: number; days: number }
// The newest measurement before a day and the newest from it on, for every keyword around its day.
// The list that confirmed a loss can be shorter than the lost place. The place is lost all the same.
export async function around(tx: Tx, s: Scope, asked: readonly Moment[]) {
  const side = (from: SQL, to: SQL, depth = sql`p.depth`) => sql`(SELECT to_jsonb(x) FROM (
      SELECT p.day,p.profile,p."position" AS pos,${depth} AS depth,p.url,p.results,p.own_urls,p.serp::text AS serp FROM data.rank_point p
      WHERE p.workspace_id=${s.site} AND p.keyword_id=k.id AND p.day BETWEEN ${from} AND ${to}
      ORDER BY p.day DESC,p.observed_at DESC,p.profile DESC LIMIT 1) x)`
  const lost = sql`CASE WHEN p."position" IS NULL THEN greatest(p.depth,(SELECT max(d.before_position) FROM data.rank_doubt d
      WHERE d.workspace_id=${s.site} AND d.keyword_id=k.id AND d.state='confirmed' AND d.observed_at<=p.observed_at
        AND d.observed_at>=q.day::bigint*86400000)) ELSE p.depth END`
  const column = (type: string, value: (item: Moment) => unknown) => list(asked.map(value), type)
  const result =
    await tx.execute(sql`SELECT k.id,k.phrase,k.normalized,k.target_page,${side(sql`q.day-q.days`, sql`q.day-1`)} AS before,
      ${side(sql`q.day`, sql`q.day+q.days-1`, lost)} AS after,
      EXISTS(SELECT FROM data.rank_doubt d WHERE d.workspace_id=${s.site} AND d.keyword_id=k.id
        AND d.state IN ('checking','open') AND d.observed_at/86400000 BETWEEN q.day AND q.day+q.days-1) AS doubtful
    FROM unnest(${column('uuid', (q) => q.id)},${column('integer', (q) => q.day)},${column('integer', (q) => q.days)}) q(id,day,days)
    JOIN data.keyword k ON k.workspace_id=${s.site} AND k.id=q.id ORDER BY k.normalized,k.id`)
  return z.array(Around).parse(result.rows)
}

// Other websites that moved up past the own one. Who stands in the same place as before passed
// nobody, the own website only fell behind it. each: the ten best for every keyword, otherwise the
// ten that passed most of them, with the places from the keyword where they stand best.
export async function passed(tx: Tx, s: Scope, rows: Around[], each = false) {
  const pairs = rows.flatMap(({ id, before, after }) =>
    before?.results && after?.results ? [{ id, before, after }] : [],
  )
  if (!pairs.length) return []
  const key = each ? sql`hit.id` : sql`NULL::uuid`
  const column = (type: string, value: (pair: (typeof pairs)[number]) => unknown) =>
    list(pairs.map(value), type)
  const result = await tx.execute(sql`WITH pair AS (SELECT * FROM unnest(${column('uuid', (p) => p.id)},
        ${column('integer', (p) => p.before.day)},${column('text', (p) => p.before.profile)},${column('integer', (p) => p.before.pos)},
        ${column('integer', (p) => p.before.depth)},
        ${column('integer', (p) => p.after.day)},${column('text', (p) => p.after.profile)},${column('integer', (p) => p.after.pos)})
        x(id,bday,bprofile,bpos,bdepth,aday,aprofile,apos)),
      hit AS (SELECT x.id,x.bpos,x.bdepth,h.host,min(h.organic) AS after,
          (SELECT min(b.organic) FROM data.rank_hit b WHERE b.workspace_id=${s.site} AND b.keyword_id=x.id AND b.day=x.bday
            AND b.profile=x.bprofile AND b.host=h.host) AS before
        FROM pair x JOIN data.rank_hit h ON h.workspace_id=${s.site} AND h.keyword_id=x.id AND h.day=x.aday AND h.profile=x.aprofile
        WHERE h.organic<coalesce(x.apos,101) AND NOT ${ownSql(s, sql`h.host`)} GROUP BY x.id,x.bday,x.bprofile,x.bpos,x.bdepth,h.host)
    SELECT id,host,EXISTS(SELECT FROM data.competitor c WHERE c.workspace_id=${s.site} AND c.state='confirmed' AND c.host=x.host) AS fixed,
      keywords,before,after
    FROM (SELECT ${key} AS id,host,count(*) AS keywords,(array_agg(before ORDER BY after,before DESC NULLS FIRST))[1] AS before,min(after) AS after,
        row_number() OVER (PARTITION BY ${key} ORDER BY count(*) DESC,min(after),host) AS place
      FROM hit WHERE bpos IS NOT NULL AND (before>greatest(bpos,after) OR (before IS NULL AND after<=bdepth)) GROUP BY 1,host) x WHERE place<=10 ORDER BY id,place`)
  return z
    .array(
      z.object({
        id: z.uuid().nullable(),
        host: z.string(),
        fixed: z.boolean(),
        keywords: n,
        before: n.nullable(),
        after: n,
      }),
    )
    .parse(result.rows)
}

// How many keywords of the whole website lost since the day, of those measured on both sides.
export async function websiteLoss(tx: Tx, s: Scope, day: number, days: number) {
  const result = await tx.execute(sql`WITH ${keywordCte(s, {})},
      ${stateCtes('cur', s, day + days - 1)},${stateCtes('prv', s, day - 1)}
    SELECT count(*) AS compared,count(*) FILTER (WHERE p.pos<coalesce(c.pos,c.depth+1)) AS lost
    FROM cur c JOIN prv p ON p.keyword_id=c.keyword_id WHERE c.day>=${day} AND p.day>=${day - days} AND p.pos IS NOT NULL`)
  return z.object({ compared: n, lost: n }).parse(result.rows[0])
}

const Check = z.object({
  checked_at: n,
  complete: z.boolean(),
  rule_version: n.nullable(),
  status: n.nullable(),
  issues: z.array(z.string()).nullable(),
  incoming: n.nullable(),
  title: z.string().nullable(),
  noindex: z.boolean().nullable(),
  words: n.nullable(),
})
export type Check = z.infer<typeof Check>
export const knownRules = (issues: string[] | null) =>
  (issues ?? []).flatMap((rule) => Rule.safeParse(rule).data ?? [])
export type PageChecks = { before: Check | null; since: Check[] }
const noChecks: PageChecks = { before: null, since: [] }
const ever = 100000
// What the website checks saw of pages (data.page_checks): the last one before `from` that has the
// page and the first ones from then on. open: a connection needs the right to read the audit, a
// person needs nothing more than this page.
export async function checks(
  tx: Tx,
  s: Scope,
  pages: readonly { url: string; from: number; to?: number }[],
  most = 1,
) {
  const column = (type: string, value: (page: (typeof pages)[number]) => unknown) =>
    list(pages.map(value), type)
  const right = await tx.execute(sql`SELECT data.lends(${s.site},'audit') AS open`)
  const { open } = z.object({ open: z.boolean() }).parse(right.rows[0])
  const result =
    open && pages.length
      ? await tx.execute(sql`SELECT * FROM data.page_checks(${s.site},${column('text', (p) => p.url)},
          ${column('integer', (p) => p.from)},${column('integer', (p) => p.to ?? ever)},${most})`)
      : { rows: [] }
  const rows = z.array(Check.extend({ n, since: z.boolean() })).parse(result.rows)
  return {
    open,
    pages: pages.map((_, i): PageChecks => {
      const own = rows.filter((row) => row.n === i + 1)
      if (!own.length) return noChecks
      return { before: own.find((row) => !row.since) ?? null, since: own.filter((row) => row.since) }
    }),
  }
}

const side = <T extends z.ZodType>(value: T) => z.object({ before: value, after: value })
const Search = z.object({
  from: z.string(),
  to: z.string(),
  previousFrom: z.string(),
  previousTo: z.string(),
  clicks: side(n),
  impressions: side(n),
  position: side(z.coerce.number().nullable()),
})
export type Search = z.infer<typeof Search>
// Search Console figures of queries or pages around their day: from the rows, and what those
// leave open from the stored reports.
export async function search(
  tx: Tx,
  s: Scope,
  dimension: 'query' | 'page',
  asked: readonly { key: string; day: string }[],
) {
  if (!asked.length) return []
  type Asked = (typeof asked)[number]
  const columns = (items: readonly Asked[]) =>
    sql`${list(
      items.map(({ key }) => key),
      'text',
    )},${list(
      items.map(({ day }) => day),
      'date',
    )}`
  const result =
    await tx.execute(sql`SELECT data.search_around(${s.site},${dimension},q.key,q.day) AS value
    FROM unnest(${columns(asked)}) WITH ORDINALITY q(key,day,n) ORDER BY q.n`)
  const values = z
    .array(z.object({ value: Search.nullable() }))
    .parse(result.rows)
    .map(({ value }) => value)
  const open = asked.flatMap((item, i) => (values[i] ? [] : [{ ...item, i }]))
  if (!open.length) return values
  const reported = await tx.execute(
    sql`SELECT n,value FROM data.search_reported(${s.site},${dimension},${columns(open)})`,
  )
  for (const row of z.array(z.object({ n, value: Search })).parse(reported.rows))
    values[open[row.n - 1]!.i] = row.value
  return values
}
// Why there are none: closed, not connected, nothing stored for the day or no row of its own.
export async function searchGap(tx: Tx, s: Scope, day: string) {
  const result = await tx.execute(sql`SELECT data.search_gap(${s.site},${day}::date) AS gap`)
  return z
    .enum(['searchClosed', 'searchNotConnected', 'noSearchData', 'noSearchRow'])
    .parse(result.rows[0]?.gap)
}

// Every day a keyword was measured on, with the elements of its result page.
export async function points(tx: Tx, s: Scope, id: string, from: number, to: number) {
  const result =
    await tx.execute(sql`SELECT DISTINCT ON (day) day,profile,"position" AS pos,depth,results,serp::text AS serp
    FROM data.rank_point WHERE workspace_id=${s.site} AND keyword_id=${id} AND day BETWEEN ${from} AND ${to}
    ORDER BY day,observed_at DESC,profile DESC`)
  return z
    .array(
      z.object({
        day: n,
        profile: z.string(),
        pos: n.nullable(),
        depth: n,
        results: n,
        serp: z.coerce.bigint().nullable(),
      }),
    )
    .parse(result.rows)
}
export type Point = Awaited<ReturnType<typeof points>>[number]
// The best other websites in one result list.
export async function leaders(tx: Tx, s: Scope, id: string, at: Point, most: number) {
  const result = await tx.execute(sql`SELECT h.host,EXISTS(SELECT FROM data.competitor c
        WHERE c.workspace_id=${s.site} AND c.state='confirmed' AND c.host=h.host) AS fixed
    FROM data.rank_hit h WHERE h.workspace_id=${s.site} AND h.keyword_id=${id} AND h.day=${at.day} AND h.profile=${at.profile}
      AND h.organic IS NOT NULL AND NOT ${ownSql(s, sql`h.host`)} GROUP BY h.host ORDER BY min(h.organic) LIMIT ${most}`)
  return z.array(z.object({ host: z.string(), fixed: z.boolean() })).parse(result.rows)
}
// Where these websites stood in the lists of the points.
export async function places(tx: Tx, s: Scope, id: string, at: readonly Point[], hosts: string[]) {
  if (!hosts.length || !at.length) return []
  const result = await tx.execute(sql`SELECT h.host,h.day,min(h.organic) AS pos FROM data.rank_hit h
    JOIN unnest(${list(
      at.map(({ day }) => day),
      'integer',
    )},${list(
      at.map(({ profile }) => profile),
      'text',
    )}) q(day,profile)
      ON q.day=h.day AND q.profile=h.profile
    WHERE h.workspace_id=${s.site} AND h.keyword_id=${id} AND h.host=ANY(${list(hosts, 'text')}) AND h.organic IS NOT NULL
    GROUP BY h.host,h.day`)
  return z.array(z.object({ host: z.string(), day: n, pos: n })).parse(result.rows)
}
