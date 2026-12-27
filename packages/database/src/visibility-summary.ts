import { and, asc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { Day, Window } from '@crawlfoundry/contracts/analytics'
import { Revision } from '@crawlfoundry/contracts/access'
import { Answer, Competitor, DocumentId, DocumentTitle, Prompt } from '@crawlfoundry/contracts/documents'
import { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import {
  AnswerOrigin,
  summarySourceLimit,
  type AnswerPeriod,
} from '@crawlfoundry/contracts/visibility-summary'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { documents as d } from './schema.ts'

// Figures of a period from the counted rows of visibility_evidence.sql. Row security decides which
// rows a person or an approved agent sees, so both read the same statements.

const n = z.coerce.number().int().nonnegative()
const time = z.coerce.number().int().positive()

const Reader = z.object({
  period: Window,
  zone: z.string(),
  since: z.number(),
  until: z.number(),
  before: z.number(),
  questions: z.array(
    Prompt.pick({ text: true, brand: true, market: true, language: true }).extend({ id: DocumentId }),
  ),
  runs: z.array(z.object({ id: z.uuid(), at: time, day: Day, settled: z.boolean() })),
  running: z.object({ answers: n, expected: n }).nullable(),
})
export type Reader = z.infer<typeof Reader>
export async function reader(tx: Tx, s: Scope, period: AnswerPeriod) {
  const [from, to, days] = 'days' in period ? [null, null, period.days] : [period.from, period.to, null]
  const { rows } = await tx.execute(
    sql`SELECT data.visibility_reader(${s.site},${from}::date,${to}::date,${days}::integer) AS value`,
  )
  return Reader.parse(rows[0]?.value)
}

export const today = async (tx: Tx, s: Scope) => (await reader(tx, s, { days: 1 })).period.to
// The last day with an answer, today without any. Both in the time zone of the organization, in
// which the reader above counts too. UTC would leave out the hours in which the two days differ.
export async function lastDay(tx: Tx, s: Scope) {
  const { zone, period } = await reader(tx, s, { days: 1 })
  const { rows } = await tx.execute(sql`SELECT least((to_timestamp(max(measured_at)/1000.0)
      AT TIME ZONE ${zone}::text)::date,${period.to}::date)::text AS day
    FROM data.visibility_answer WHERE workspace_id=${s.site}`)
  return Day.parse(rows[0]?.day)
}

// Which modules around the visibility a person may read. An approved agent has none of them.
export async function around(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(
    sql`SELECT coalesce(app.module_site('competition',false)=${s.site}::uuid,false) AS competition,
      coalesce(app.module_site('keywords',false)=${s.site}::uuid,false) AS keywords`,
  )
  return z.object({ competition: z.boolean(), keywords: z.boolean() }).parse(rows[0])
}

export const watched = (r: Reader) =>
  sql`(SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(r.questions.map((q) => q.id))}::jsonb))`
// A run that is not settled does not count yet, and only watched questions do.
export const inside = (s: Scope, r: Reader) => sql`a.workspace_id=${s.site} AND a.prompt IN ${watched(r)}
  AND (a.run IS NULL OR a.run NOT IN (SELECT value::uuid
    FROM jsonb_array_elements_text(${JSON.stringify(r.runs.filter((run) => !run.settled).map((run) => run.id))}::jsonb)))`

// A changed model stays the same assistant. Without a known provider the model is all there is.
export const assistant = sql`CASE WHEN a.provider IS NULL OR a.provider IN ('openrouter','local')
  THEN lower(btrim(a.model)) ELSE a.provider END`

// The answers of one origin in both periods. An unreadable or not yet counted one is left out.
export const picked = (
  s: Scope,
  r: Reader,
  origin: AnswerOrigin,
  source?: string,
  mentioned?: boolean,
) => sql`
  SELECT a.answer,a.prompt,a.question,${assistant} AS who,a.provider,a.model,a.measured_at,a.run,a.mentioned,a.cited,
    a.measured_at>=${r.since} AS recent
  FROM data.visibility_answer a WHERE ${inside(s, r)} AND a.measured_at>=${r.before} AND a.measured_at<${r.until}
    AND a.origin=${origin} AND a.mentioned ${mentioned === undefined ? sql`IS NOT NULL` : sql`=${mentioned}`} ${source === undefined ? sql`` : sql`AND ${assistant}=${source}`}`

const Origin = z.object({ origin: AnswerOrigin, recent: n, answers: n, waiting: n, before: n })
// The answers of the period, and how many of it and of the period before are not counted yet.
export async function origins(tx: Tx, s: Scope, r: Reader) {
  const { rows } = await tx.execute(sql`SELECT w.origin,count(*) FILTER (WHERE w.recent) AS recent,
      count(*) FILTER (WHERE w.recent AND w.mentioned IS NOT NULL) AS answers,
      count(*) FILTER (WHERE w.recent AND w.open) AS waiting,count(*) FILTER (WHERE NOT w.recent AND w.open) AS before
    FROM (SELECT a.origin,a.mentioned,a.measured_at>=${r.since} AS recent,a.counted_at IS NULL
        OR (c.workspace_id IS NOT NULL AND (c.reached IS NULL OR a.answer>c.reached)) AS open
      FROM data.visibility_answer a LEFT JOIN data.visibility_recount c ON c.workspace_id=a.workspace_id
      WHERE ${inside(s, r)} AND a.measured_at>=${r.before} AND a.measured_at<${r.until}) w
    GROUP BY w.origin ORDER BY 3 DESC,1`)
  return z.array(Origin).parse(rows)
}

export const Pair = z.object({
  prompt: DocumentId,
  question: z.string().nullable(),
  who: z.string(),
  provider: VisibilityProvider.nullable(),
  model: Answer.shape.model,
  answers: n,
  mentioned: n,
  cited: n,
  answers_before: n,
  mentioned_before: n,
  cited_before: n,
})
export type Pair = z.infer<typeof Pair>
// One row for each question, as it was asked, and assistant.
export async function pairs(tx: Tx, s: Scope, r: Reader, origin: AnswerOrigin) {
  const { rows } = await tx.execute(sql`WITH a AS MATERIALIZED (${picked(s, r, origin)})
    SELECT a.prompt,a.question,a.who,(array_agg(a.provider ORDER BY a.measured_at DESC))[1] AS provider,
      (array_agg(a.model ORDER BY a.measured_at DESC))[1] AS model,
      count(*) FILTER (WHERE a.recent) AS answers,count(*) FILTER (WHERE a.recent AND a.mentioned) AS mentioned,
      count(*) FILTER (WHERE a.recent AND a.cited) AS cited,count(*) FILTER (WHERE NOT a.recent) AS answers_before,
      count(*) FILTER (WHERE NOT a.recent AND a.mentioned) AS mentioned_before,
      count(*) FILTER (WHERE NOT a.recent AND a.cited) AS cited_before
    FROM a GROUP BY a.prompt,a.question,a.who`)
  return z.array(Pair).parse(rows)
}

export const Voice = z.object({
  prompt: DocumentId,
  question: z.string().nullable(),
  who: z.string(),
  domain: z.string(),
  mentioned: n,
  before: n,
})
export type Voice = z.infer<typeof Voice>
// How many answers of a pair name each stored competitor.
export async function voices(tx: Tx, s: Scope, r: Reader, origin: AnswerOrigin) {
  const { rows } = await tx.execute(sql`WITH a AS MATERIALIZED (${picked(s, r, origin)})
    SELECT a.prompt,a.question,a.who,m.domain,count(*) FILTER (WHERE a.recent) AS mentioned,
      count(*) FILTER (WHERE NOT a.recent) AS before
    FROM a JOIN data.visibility_mention m ON m.workspace_id=${s.site} AND m.answer=a.answer
    WHERE m.named AND NOT m.own GROUP BY a.prompt,a.question,a.who,m.domain`)
  return z.array(Voice).parse(rows)
}

// The answers of the course: each one at its measurement, and there only the newest one for a question
// and an assistant. Needs a.
export const drawn = (s: Scope, r: Reader) => sql`
  drawn AS MATERIALIZED (SELECT x.* FROM (
    SELECT o.*,row_number() OVER (PARTITION BY o.place,o.prompt,o.who ORDER BY o.measured_at DESC,o.answer) AS turn
    FROM (SELECT a.answer,a.prompt,a.who,a.measured_at,a.mentioned,a.cited,
        CASE WHEN m.answer IS NULL THEN a.run ELSE m.place END AS place,
        (to_timestamp(a.measured_at/1000.0) AT TIME ZONE ${r.zone}::text)::date AS day
      FROM a LEFT JOIN data.visibility_added(${s.site},${r.since},${r.until}) m ON m.answer=a.answer
      WHERE a.recent AND m.kept IS NOT FALSE) o) x
    WHERE x.place IS NULL OR x.turn=1)`

const Point = z.object({
  run: z.uuid().nullable(),
  day: Day,
  at: time,
  answers: n,
  mentioned: n,
  cited: n,
})
// Oldest first. A run is one measurement, however long its answers took.
export async function points(tx: Tx, s: Scope, r: Reader, origin: AnswerOrigin) {
  const { rows } = await tx.execute(sql`WITH a AS MATERIALIZED (${picked(s, r, origin)}),${drawn(s, r)}
    SELECT w.place AS run,min(w.day)::text AS day,min(w.measured_at) AS at,count(*) AS answers,
      count(*) FILTER (WHERE w.mentioned) AS mentioned,count(*) FILTER (WHERE w.cited) AS cited
    FROM drawn w GROUP BY w.place,CASE WHEN w.place IS NULL THEN w.day END ORDER BY 3,1`)
  return z.array(Point).parse(rows)
}

export type KnownSite = { domain: string; owner: 'own' | 'rival' }
// Hosts of the links as websites: a subdomain belongs to the stored website above it, every other
// host to its registrable domain. "beispiel.de" never takes in "meinbeispiel.de".
export const websites = (known: readonly KnownSite[]) => sql`
  SELECT h.host,coalesce(k.domain,h.domain) AS site,coalesce(k.owner,'other') AS owner
  FROM (SELECT DISTINCT l.host,l.domain FROM link l) h LEFT JOIN LATERAL (
    SELECT x.domain,x.owner FROM jsonb_to_recordset(${JSON.stringify(known)}::jsonb) x(domain text,owner text)
    WHERE h.host=x.domain OR right(h.host,length(x.domain)+1)='.'||x.domain
    ORDER BY x.owner='own' DESC,length(x.domain) DESC,x.domain LIMIT 1) k ON true`

const Source = z.object({ domain: z.string(), answers: n, own: z.boolean(), total: n })
export async function sources(
  tx: Tx,
  s: Scope,
  r: Reader,
  origin: AnswerOrigin,
  known: readonly KnownSite[],
) {
  const { rows } = await tx.execute(sql`WITH a AS MATERIALIZED (${picked(s, r, origin)}),
    link AS MATERIALIZED (SELECT DISTINCT c.answer,c.host,c.domain FROM a
      JOIN data.visibility_citation c ON c.workspace_id=${s.site} AND c.answer=a.answer
      WHERE a.recent AND c.kind='cited'),
    website AS MATERIALIZED (${websites(known)})
    SELECT w.site AS domain,count(DISTINCT l.answer) AS answers,w.owner='own' AS own,count(*) OVER () AS total
    FROM link l JOIN website w ON w.host=l.host GROUP BY w.site,w.owner
    ORDER BY 2 DESC,1 LIMIT ${summarySourceLimit}`)
  return z.array(Source).parse(rows)
}

export async function competitors(tx: Tx, s: Scope) {
  const rows = await tx
    .select({ id: d.id, body: d.body })
    .from(d)
    .where(and(eq(d.workspaceId, s.site), eq(d.kind, 'competitor')))
    .orderBy(asc(d.createdAt), asc(d.id))
  // The same domain can be stored for several markets. It is one competitor here.
  const found = new Map<string, { id: DocumentId; body: Competitor }>()
  for (const row of rows) {
    const rival = { id: DocumentId.parse(row.id), body: Competitor.parse(row.body) }
    const before = found.get(rival.body.domain)
    if (!before || (!before.body.brand && rival.body.brand)) found.set(rival.body.domain, rival)
  }
  return [...found.values()]
}

const RivalDocument = z.object({
  id: DocumentId,
  version: Revision,
  title: DocumentTitle,
  body: Competitor,
})
// Every stored entry of one competitor, one for each market.
export async function rivalDocuments(tx: Tx, s: Scope, domain: string) {
  const rows = await tx
    .select({ id: d.id, version: d.version, title: d.title, body: d.body })
    .from(d)
    .where(and(eq(d.workspaceId, s.site), eq(d.kind, 'competitor'), sql`${d.body}->>'domain'=${domain}`))
  return z.array(RivalDocument).parse(rows)
}
