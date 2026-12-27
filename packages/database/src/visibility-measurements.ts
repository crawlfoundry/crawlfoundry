import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { DocumentId, Answer } from '@crawlfoundry/contracts/documents'
import { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import {
  AnswerOrigin,
  measurementLimit,
  MeasurementId,
} from '@crawlfoundry/contracts/visibility-summary'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { roomy } from './keyword-library.ts'
import {
  around,
  assistant,
  competitors,
  drawn,
  inside,
  watched,
  websites,
  type KnownSite,
  type Reader,
} from './visibility-summary.ts'

// The measurements over all assistants, whatever origin their answers have. Which answer belongs to
// which measurement is the rule of visibility-summary.ts. Row security decides what is read.

const n = z.coerce.number().int().nonnegative()
const time = z.coerce.number().int().positive()

export async function defaults(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT data.visibility_defaults(${s.site}) AS providers`)
  return z.array(VisibilityProvider).nullable().parse(rows[0]?.providers)
}
export async function saveDefaults(tx: Tx, s: Scope, providers: VisibilityProvider[]) {
  const { rows } = await tx.execute(
    sql`SELECT data.save_visibility_defaults(${s.site},${JSON.stringify(providers)}::jsonb) AS saved`,
  )
  return rows[0]?.saved === true
}

// The same name in two origins is two assistants.
export const speaker = sql`concat_ws(':',a.origin,${assistant})`
const read = sql`SELECT a.answer,a.prompt,a.question,${speaker} AS who,a.provider,a.model,a.origin,
  a.measured_at,a.run,a.mentioned,a.cited,true AS recent FROM data.visibility_answer a`
const within = (r: Reader) => sql`a.measured_at>=${r.since} AND a.measured_at<${r.until}`
export const underway = (r: Reader) => r.runs.findLast((run) => !run.settled)?.id
// One row for each question, assistant and measurement: its newest answer. Until something was
// finished in this period, the answers of the run on its way are the only measurement.
export const counted = (s: Scope, r: Reader) => {
  const run = underway(r)
  return sql`
  a AS MATERIALIZED (${read} WHERE ${inside(s, r)} AND ${within(r)} AND a.mentioned IS NOT NULL),
  ${drawn(s, r)},
  settled AS MATERIALIZED (SELECT a.*,x.point FROM (
      SELECT DISTINCT ON (w.point,w.prompt,w.who) w.answer,w.point
      FROM (SELECT d.*,coalesce(d.place::text,d.day::text) AS point FROM drawn d) w
      ORDER BY w.point,w.prompt,w.who,w.measured_at DESC,w.answer) x JOIN a ON a.answer=x.answer),
  counted AS MATERIALIZED (SELECT * FROM settled ${
    run
      ? sql`UNION ALL SELECT x.*,x.run::text FROM (${read} WHERE a.workspace_id=${s.site} AND ${within(r)}
          AND a.run=${run} AND a.prompt IN ${watched(r)} AND a.mentioned IS NOT NULL) x
        WHERE NOT EXISTS(SELECT FROM settled)`
      : sql``
  })`
}
// The measurements with everything they asked, and how much each has in common with the last one
// that has an answer. One more than is shown, so the oldest one knows whether its questions changed.
// An answer whose question cannot be proven any more is compared with nothing. Needs counted.
const spans = (s: Scope, r: Reader) => sql`
  request AS MATERIALIZED (
    SELECT coalesce(a.place::text,(to_timestamp(a.measured_at/1000.0) AT TIME ZONE ${r.zone}::text)::date::text) AS point,
      a.prompt,${speaker} AS who,a.provider,a.model,a.origin,a.measured_at
    FROM data.visibility_requests(${s.site},${r.since},${r.until}) a
    UNION ALL SELECT c.point,c.prompt,c.who,c.provider,c.model,c.origin,c.measured_at FROM counted c),
  point AS MATERIALIZED (SELECT q.point,min(q.measured_at) AS at,count(DISTINCT q.prompt) AS questions,
      md5(string_agg(DISTINCT q.prompt::text,',' ORDER BY q.prompt::text)) AS asked_questions
    FROM request q GROUP BY q.point ORDER BY 2 DESC,1 LIMIT ${measurementLimit + 1}),
  last AS (SELECT p.point FROM point p WHERE p.point IN (SELECT c.point FROM counted c) ORDER BY p.at DESC,p.point LIMIT 1),
  shared AS (SELECT c.point,count(*) AS pairs,count(l.answer) AS common,
      bool_or(c.provider IN ('google_ai_overview','google_ai_mode')
        AND c.measured_at < data.google_citation_start() AND l.measured_at >= data.google_citation_start()
        AND EXISTS (SELECT FROM data.visibility_citation x WHERE x.workspace_id=${s.site}
          AND x.answer=l.answer AND x.kind='cited' AND x.page=x.host)) AS changed
    FROM counted c
    LEFT JOIN counted l ON l.point=(SELECT point FROM last) AND l.prompt=c.prompt AND l.question=c.question AND l.who=c.who
    GROUP BY c.point)`
const Span = z.object({
  point: MeasurementId,
  at: time,
  // Of the whole measurement, compared with the last one that has an answer.
  last: z.boolean(),
  pairs: n,
  common: n,
  changed: z.boolean().optional(),
})
export type Span = z.infer<typeof Span>
// Oldest first. pairs are the answers. Everything after it in the same transaction is roomy as well.
export async function measured(tx: Tx, s: Scope, r: Reader) {
  await roomy(tx)
  const { rows } = await tx.execute(sql`WITH ${counted(s, r)},${spans(s, r)}
    SELECT p.point,p.at,p.point IS NOT DISTINCT FROM (SELECT point FROM last) AS last,
      coalesce(h.pairs,0) AS pairs,coalesce(h.common,0) AS common,coalesce(h.changed,false) AS changed
    FROM point p LEFT JOIN shared h ON h.point=p.point ORDER BY p.at,p.point`)
  return z.array(Span).parse(rows)
}

export const Who = {
  who: z.string(),
  provider: VisibilityProvider.nullable(),
  model: Answer.shape.model,
  origin: AnswerOrigin,
}
const Tally = z.object({
  domain: z.string(),
  own: z.boolean(),
  mentioned: n,
  cited: n,
  best: z.int().positive().nullable(),
})
export type Tally = z.infer<typeof Tally>
const Line = z.object({
  ...Span.shape,
  questions: n,
  // Changes when another set of questions was asked.
  asked_questions: z.string(),
  ...Who,
  asked: n,
  answers: n,
  brands: z.array(Tally),
})
export type Line = z.infer<typeof Line>
// The place of each named brand: what a person read in the assistant, else the order of the names in
// the text. ordered: a competitor with a name is stored. Without one the own brand has nobody beside it.
export const places = (s: Scope, ordered: boolean) => sql`
  SELECT m.answer,m.domain,m.own,m.named,m.cited,CASE WHEN m.named THEN coalesce(m.stated,${
    ordered
      ? sql`CASE WHEN m.spot IS NOT NULL THEN rank() OVER (PARTITION BY m.answer,m.named AND m.spot IS NOT NULL ORDER BY m.spot) END`
      : sql`NULL`
  }) END::integer AS place
  FROM data.visibility_mention m WHERE m.workspace_id=${s.site}`
// Whether the order of the names says anything for the one who reads.
export async function ordered(tx: Tx, s: Scope) {
  const bare = (host: string) => host.replace(/^www\./, '')
  if (!(await around(tx, s)).competition) return false
  const rivals = await competitors(tx, s)
  return rivals.some(({ body }) => body.brand && bare(body.domain) !== bare(s.domain))
}
// The place of the own brand in one answer. answer is a column of the query around it.
export const ownPlace = (s: Scope, known: boolean, answer: SQL) =>
  sql`(SELECT p.place FROM (${places(s, known)} AND m.answer=${answer}) p WHERE p.own)`

// Oldest first, one row for each measurement and assistant.
export async function course(tx: Tx, s: Scope, r: Reader, ordered: boolean) {
  await roomy(tx)
  const { rows } = await tx.execute(sql`WITH ${counted(s, r)},${spans(s, r)},
    line AS (SELECT q.point,q.who,(array_agg(q.provider ORDER BY q.measured_at DESC))[1] AS provider,
        (array_agg(q.model ORDER BY q.measured_at DESC))[1] AS model,min(q.origin) AS origin,count(DISTINCT q.prompt) AS asked
      FROM request q WHERE q.point IN (SELECT p.point FROM point p) GROUP BY q.point,q.who),
    brand AS (SELECT c.point,c.who,m.domain,m.own,count(*) FILTER (WHERE m.named) AS mentioned,
        count(*) FILTER (WHERE m.cited) AS cited,min(m.place) AS best
      FROM counted c JOIN (${places(s, ordered)} AND m.answer IN (SELECT c.answer FROM counted c)) m ON m.answer=c.answer
      GROUP BY c.point,c.who,m.domain,m.own),
    named AS (SELECT b.point,b.who,jsonb_agg(jsonb_build_object('domain',b.domain,'own',b.own,'mentioned',b.mentioned,
        'cited',b.cited,'best',b.best)) AS brands FROM brand b GROUP BY b.point,b.who),
    given AS (SELECT c.point,c.who,count(*) AS answers FROM counted c GROUP BY c.point,c.who)
    SELECT l.*,p.at,p.questions,p.asked_questions,p.point IS NOT DISTINCT FROM (SELECT point FROM last) AS last,
      coalesce(g.answers,0) AS answers,coalesce(b.brands,'[]') AS brands,coalesce(h.pairs,0) AS pairs,coalesce(h.common,0) AS common,coalesce(h.changed,false) AS changed
    FROM line l JOIN point p ON p.point=l.point LEFT JOIN shared h ON h.point=l.point
      LEFT JOIN given g ON g.point=l.point AND g.who=l.who LEFT JOIN named b ON b.point=l.point AND b.who=l.who
    ORDER BY p.at,l.point,l.origin,l.who`)
  return z.array(Line).parse(rows)
}

export type Pair = { now: MeasurementId; before: MeasurementId }
const Moves = z.object({
  pairs: z.record(z.string(), n),
  brands: z.array(
    z.object({
      who: z.string(),
      domain: z.string(),
      own: z.boolean(),
      mentioned: z.int(),
      cited: z.int(),
    }),
  ),
  // Only pairs in which something changed for the own brand.
  moves: z.array(
    z.object({
      prompt: DocumentId,
      question: z.string(),
      ...Who,
      answer: DocumentId,
      earlier: DocumentId,
      mentioned: z.boolean(),
      cited: z.boolean(),
      place: z.int().positive().nullable(),
      was_mentioned: z.boolean(),
      was_cited: z.boolean(),
      was_place: z.int().positive().nullable(),
    }),
  ),
})
export type Move = z.infer<typeof Moves>['moves'][number]
// Two measurements against each other, only the questions that the same assistant answered in both.
export async function moves(tx: Tx, s: Scope, r: Reader, ordered: boolean, { now, before }: Pair) {
  const { rows } = await tx.execute(sql`WITH ${counted(s, r)},
    both_times AS MATERIALIZED (SELECT c.prompt,c.question,c.who,c.provider,c.model,c.origin,c.answer,c.mentioned,c.cited,
        o.answer AS earlier,o.mentioned AS was_mentioned,o.cited AS was_cited
      FROM counted c JOIN counted o ON o.prompt=c.prompt AND o.question=c.question AND o.who=c.who
      WHERE c.point=${now} AND o.point=${before}),
    hit AS MATERIALIZED (${places(s, ordered)}
      AND m.answer IN (SELECT b.answer FROM both_times b UNION ALL SELECT b.earlier FROM both_times b)),
    side AS (SELECT b.who,b.answer,1 AS turn FROM both_times b UNION ALL SELECT b.who,b.earlier,-1 FROM both_times b),
    step AS (SELECT d.who,h.domain,h.own,coalesce(sum(d.turn) FILTER (WHERE h.named),0) AS mentioned,
        coalesce(sum(d.turn) FILTER (WHERE h.cited),0) AS cited
      FROM side d JOIN hit h ON h.answer=d.answer GROUP BY d.who,h.domain,h.own),
    move AS (SELECT b.*,h.place,o.place AS was_place FROM both_times b LEFT JOIN hit h ON h.own AND h.answer=b.answer
      LEFT JOIN hit o ON o.own AND o.answer=b.earlier)
    SELECT coalesce((SELECT jsonb_object_agg(x.who,x.pairs) FROM (SELECT b.who,count(*) AS pairs FROM both_times b GROUP BY b.who) x),'{}') AS pairs,
      coalesce((SELECT jsonb_agg(p) FROM step p),'[]') AS brands,
      coalesce((SELECT jsonb_agg(m) FROM move m WHERE (m.mentioned,m.cited)<>(m.was_mentioned,m.was_cited)
        OR m.place<>m.was_place),'[]') AS moves`)
  return Moves.parse(rows[0])
}

const Used = { answers: n, cited: n, read: n }
const Source = z.object({
  key: z.string(),
  domain: z.string(),
  owner: z.enum(['own', 'rival', 'other']),
  ...Used,
  questions: n,
  total: n,
  assistants: z.array(z.object({ ...Who, ...Used })),
})
// The pages or websites behind the answers of one measurement. An answer counts once for each of
// them, however many links it has, and as read only when it links to none of its pages.
export async function sources(
  tx: Tx,
  s: Scope,
  r: Reader,
  point: MeasurementId,
  known: readonly KnownSite[],
  limit: number,
) {
  const group = (key: 'pages' | 'domains') => sql`
    SELECT coalesce((SELECT jsonb_agg(t ORDER BY t.answers DESC,t.key) FROM (
      SELECT i.key,i.site AS domain,i.owner,i.answers,i.cited,i.answers-i.cited AS read,i.questions,i.total,
        (SELECT jsonb_agg(y ORDER BY y.answers DESC,y.who) FROM (SELECT u.who,
            (array_agg(u.provider))[1] AS provider,(array_agg(u.model ORDER BY u.measured_at DESC))[1] AS model,min(u.origin) AS origin,
            count(*) AS answers,count(*) FILTER (WHERE u.cited) AS cited,count(*) FILTER (WHERE NOT u.cited) AS read
          FROM ${sql.identifier(key)} u WHERE u.key=i.key GROUP BY u.who) y) AS assistants
      FROM (SELECT u.key,u.site,u.owner,count(*) AS answers,count(*) FILTER (WHERE u.cited) AS cited,
          count(DISTINCT u.prompt) AS questions,count(*) OVER () AS total
        FROM ${sql.identifier(key)} u GROUP BY u.key,u.site,u.owner ORDER BY 4 DESC,1 LIMIT ${limit}) i) t),'[]')`
  const used = (key: 'page' | 'site') => sql`
    SELECT ${key === 'page' ? sql`l.page` : sql`w.site`} AS key,w.site,w.owner,l.answer,l.prompt,l.who,l.provider,l.model,l.origin,
      l.measured_at,bool_or(l.kind='cited') AS cited
    FROM link l JOIN website w ON w.host=l.host GROUP BY 1,2,3,4,5,6,7,8,9,10`
  const { rows } = await tx.execute(sql`WITH ${counted(s, r)},
    link AS MATERIALIZED (SELECT c.answer,c.prompt,c.who,c.provider,c.model,c.origin,c.measured_at,x.host,x.domain,x.page,x.kind
      FROM counted c JOIN data.visibility_citation x ON x.workspace_id=${s.site} AND x.answer=c.answer WHERE c.point=${point}),
    website AS MATERIALIZED (${websites(known)}),
    pages AS MATERIALIZED (${used('page')}),
    domains AS MATERIALIZED (${used('site')})
    SELECT (${group('pages')}) AS pages,(${group('domains')}) AS domains`)
  return z.object({ pages: z.array(Source), domains: z.array(Source) }).parse(rows[0])
}
