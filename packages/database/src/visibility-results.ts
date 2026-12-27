import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Interval } from '@crawlfoundry/contracts/agent/common'
import { Day } from '@crawlfoundry/contracts/analytics'
import { Answer, DocumentId, Prompt } from '@crawlfoundry/contracts/documents'
import {
  historyDomainLimit,
  resultCellLimit,
  ResultCell,
  trackDayLimit,
  type AnswerHistoryQuery,
} from '@crawlfoundry/contracts/visibility-export'
import { Topic } from '@crawlfoundry/contracts/visibility'
import type { AnswerOrigin } from '@crawlfoundry/contracts/visibility-summary'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { knownMetrics } from './supplied-metrics.ts'
import { supported as localRuns } from './visibility-runs.ts'
import { ordered, ownPlace, places } from './visibility-measurements.ts'
import { picked, type Reader } from './visibility-summary.ts'

// Single answers and their course for the view of questions against assistants. Built on the counted
// rows of visibility_evidence.sql like visibility-summary.ts, but with every assistant under its model
// name and by days, because the view shows single answers and not the measurements of a plan.

const n = z.coerce.number().int().nonnegative()
const who = sql`lower(btrim(a.model))`
// In the time zone of the organization, like every other figure of the visibility.
const dayOf = (q: Selection) =>
  sql`(to_timestamp(a.measured_at/1000.0) AT TIME ZONE ${q.zone}::text)::date`
const ids = (list: readonly string[]) =>
  sql`(SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(list)}::jsonb))`

export type Selection = {
  prompts: readonly DocumentId[]
  zone: string
  since?: number
  until?: number
  origin?: AnswerOrigin | undefined
  model?: string | undefined
}
const chosen = (s: Scope, q: Selection) => sql`a.workspace_id=${s.site} AND a.prompt IN ${ids(q.prompts)}
  ${q.since === undefined ? sql`` : sql`AND a.measured_at>=${q.since}`}
  ${q.until === undefined ? sql`` : sql`AND a.measured_at<${q.until}`}
  ${q.origin ? sql`AND a.origin=${q.origin}` : sql``} ${q.model ? sql`AND ${who}=lower(btrim(${q.model}))` : sql``}`

const hits = {
  mentioned: sql`x.mentioned`,
  missing: sql`NOT x.mentioned`,
  cited: sql`x.cited`,
}
const Cell = z
  .object(ResultCell.shape)
  .extend({
    observedAt: z.coerce.number().int().positive(),
    mentionRank: z
      .int()
      .nullable()
      .transform((rank) => rank ?? undefined),
    localRun: z
      .enum(['once', 'scheduled'])
      .nullable()
      .transform((run) => run ?? undefined),
    citations: n,
    sources: n,
  })
  .transform(({ mentionRank, localRun, ...row }) => ({
    ...row,
    ...(mentionRank && row.mentioned && { mentionRank }),
    ...(localRun && { localRun }),
  }))
// The newest counted answer of every question and assistant, of one day or of the whole selection.
// With every all of them.
export async function cells(
  tx: Tx,
  s: Scope,
  q: Selection,
  day?: string,
  most: number | null = resultCellLimit,
  filter: Pick<AnswerHistoryQuery, 'domain' | 'result'> & { every?: boolean; offset?: number } = {},
) {
  if (!q.prompts.length) return { total: 0, rows: [] }
  const known = await ordered(tx, s)
  const { rows } = await tx.execute(sql`SELECT x.*,count(*) OVER () AS total,
      coalesce((d.body->>'mentionRank')::integer,${ownPlace(s, known, sql`x.id`)}) AS "mentionRank",
      ${localRuns ? sql`data.visibility_origin(${s.site},x.id)` : sql`NULL`} AS "localRun",
      (SELECT count(*) FROM data.visibility_citation c WHERE c.workspace_id=${s.site} AND c.answer=x.id AND c.kind='cited') AS citations,
      (SELECT count(*) FROM data.visibility_citation c WHERE c.workspace_id=${s.site} AND c.answer=x.id AND c.kind='read') AS sources
    FROM (SELECT ${filter.every ? sql`` : sql`DISTINCT ON (a.prompt,${who})`} a.answer AS id,a.prompt,a.provider,a.model,a.origin,a.measured_at AS "observedAt",
        a.mentioned,a.cited
      FROM data.visibility_answer a WHERE ${chosen(s, q)} AND a.mentioned IS NOT NULL
        ${day ? sql`AND ${dayOf(q)}=${day}::date` : sql``}
      ORDER BY a.prompt,${who},a.measured_at DESC,a.answer) x
    JOIN data.document d ON d.workspace_id=${s.site} AND d.id=x.id
    WHERE ${filter.result ? hits[filter.result] : sql`true`} ${
      filter.domain
        ? sql`AND EXISTS(SELECT FROM data.visibility_citation c WHERE c.workspace_id=${s.site} AND c.answer=x.id AND c.domain=${filter.domain})`
        : sql``
    }
    ORDER BY x."observedAt" DESC,x.id LIMIT ${most}::integer OFFSET ${filter.offset ?? 0}::integer`)
  return {
    total: z.object({ total: n }).optional().parse(rows[0])?.total ?? 0,
    rows: z.array(Cell).parse(rows),
  }
}

// The domains these answers link to. Each answer counts once for a domain and kind.
const LinkedDomain = z.strictObject({ domain: z.string(), citations: n, sources: n })
export async function domains(tx: Tx, s: Scope, answers: readonly DocumentId[]) {
  const linked = (kind: 'cited' | 'read') => sql`count(DISTINCT c.answer) FILTER (WHERE c.kind=${kind})`
  const { rows } =
    await tx.execute(sql`SELECT c.domain,${linked('cited')} AS citations,${linked('read')} AS sources
    FROM data.visibility_citation c WHERE c.workspace_id=${s.site} AND c.answer IN ${ids(answers)}
    GROUP BY c.domain ORDER BY 2 DESC,3 DESC,1 LIMIT ${historyDomainLimit}::integer`)
  return z.array(LinkedDomain).parse(rows)
}

// What each of these answers says besides the own brand: the competitors it names and the domains it links to.
const Named = z.object({
  answer: DocumentId,
  competitors: z.array(z.string()),
  sources: z.array(z.string()),
})
export async function named(tx: Tx, s: Scope, answers: readonly DocumentId[]) {
  const { rows } = await tx.execute(sql`SELECT a.answer,
      ARRAY(SELECT m.domain FROM data.visibility_mention m WHERE m.workspace_id=a.workspace_id AND m.answer=a.answer
        AND m.named AND NOT m.own ORDER BY m.domain) AS competitors,
      ARRAY(SELECT DISTINCT c.domain FROM data.visibility_citation c WHERE c.workspace_id=a.workspace_id AND c.answer=a.answer
        AND c.kind='cited' ORDER BY c.domain) AS sources
    FROM data.visibility_answer a WHERE a.workspace_id=${s.site} AND a.answer IN ${ids(answers)}`)
  return z.array(Named).parse(rows)
}

// The measured days, newest first, and the answers that are not counted yet.
export async function days(tx: Tx, s: Scope, q: Selection) {
  if (!q.prompts.length) return { days: [], waiting: 0 }
  const { rows } = await tx.execute(sql`SELECT
      ARRAY(SELECT DISTINCT ${dayOf(q)}::text FROM data.visibility_answer a WHERE ${chosen(s, q)} AND a.mentioned IS NOT NULL
        ORDER BY 1 DESC) AS days,
      (SELECT count(*) FROM data.visibility_answer a LEFT JOIN data.visibility_recount c ON c.workspace_id=a.workspace_id
        WHERE ${chosen(s, q)} AND (a.counted_at IS NULL
          OR (c.workspace_id IS NOT NULL AND (c.reached IS NULL OR a.answer>c.reached)))) AS waiting`)
  return z.object({ days: z.array(Day), waiting: n }).parse(rows[0])
}

// One answer for each question, assistant and day.
const daily = (s: Scope, q: Selection, through: string) => sql`
  SELECT DISTINCT ON (x.day,x.prompt,x.who) x.* FROM (
    SELECT ${dayOf(q)} AS day,a.prompt,${who} AS who,a.model,a.answer,a.measured_at,a.mentioned,a.cited
    FROM data.visibility_answer a WHERE ${chosen(s, q)} AND a.mentioned IS NOT NULL) x
  WHERE x.day<=${through}::date ORDER BY x.day,x.prompt,x.who,x.measured_at DESC,x.answer`

const Trend = z.object({
  model: Answer.shape.model,
  points: z.array(z.strictObject({ day: Day, answers: n, mentioned: n, cited: n })),
})
// The assistants in the order they were first measured, so each keeps its colour.
export async function trends(tx: Tx, s: Scope, q: Selection, through: string) {
  const { rows } = await tx.execute(sql`WITH daily AS MATERIALIZED (${daily(s, q, through)}),
    point AS (SELECT w.who,w.day,(array_agg(w.model ORDER BY w.measured_at DESC,w.answer))[1] AS model,max(w.measured_at) AS at,
      count(*) AS answers,count(*) FILTER (WHERE w.mentioned) AS mentioned,count(*) FILTER (WHERE w.cited) AS cited
      FROM daily w GROUP BY w.who,w.day)
    SELECT (array_agg(p.model ORDER BY p.day))[1] AS model,
      jsonb_agg(jsonb_build_object('day',p.day,'answers',p.answers,'mentioned',p.mentioned,'cited',p.cited) ORDER BY p.day) AS points
    FROM point p GROUP BY p.who ORDER BY min(p.day),(array_agg(p.at ORDER BY p.day))[1] DESC,p.who`)
  return z.array(Trend).parse(rows)
}

const Track = z.object({
  prompt: DocumentId,
  points: z.array(z.strictObject({ day: Day, answers: n, mentioned: n, answer: DocumentId })),
})
export async function tracks(tx: Tx, s: Scope, q: Selection, days: readonly string[]) {
  const shown = days.slice(0, trackDayLimit)
  const [through] = shown
  const since = shown.at(-1)
  if (!through || !since) return []
  const { rows } = await tx.execute(sql`WITH daily AS MATERIALIZED (${daily(s, q, through)})
    SELECT x.prompt,jsonb_agg(jsonb_build_object('day',x.day,'answers',x.answers,'mentioned',x.mentioned,'answer',x.answer)
      ORDER BY x.day) AS points
    FROM (SELECT w.prompt,w.day,count(*) AS answers,count(*) FILTER (WHERE w.mentioned) AS mentioned,
        (array_agg(w.answer ORDER BY w.mentioned DESC,w.measured_at DESC,w.answer))[1] AS answer
      FROM daily w WHERE w.day>=${since}::date GROUP BY w.prompt,w.day) x GROUP BY x.prompt`)
  return z.array(Track).parse(rows)
}

const Source = z.object({
  ...ResultCell.pick({ origin: true, provider: true }).shape,
  localRun: z.enum(['once', 'scheduled']).nullable(),
  counted: z.boolean(),
  rank: z.int().positive().nullable(),
  brands: z.array(
    z.strictObject({
      domain: z.string(),
      named: z.boolean(),
      cited: z.boolean(),
      rank: z.int().positive().nullable(),
    }),
  ),
})
export async function source(tx: Tx, s: Scope, answer: DocumentId) {
  const known = await ordered(tx, s)
  const { rows } = await tx.execute(sql`SELECT a.origin,a.provider,a.counted_at IS NOT NULL AS counted,
      ${localRuns ? sql`data.visibility_origin(${s.site},a.answer)` : sql`NULL`} AS "localRun",
      (SELECT coalesce(jsonb_agg(jsonb_build_object('domain',m.domain,'named',m.named,'cited',m.cited,'rank',m.place) ORDER BY m.own DESC,m.domain),'[]')
        FROM (${places(s, known)} AND m.answer=${answer}) m) AS brands,${ownPlace(s, known, sql`a.answer`)} AS rank
    FROM data.visibility_answer a WHERE a.workspace_id=${s.site} AND a.answer=${answer}`)
  return Source.optional().parse(rows[0])
}

const Voice = z.object({
  key: Day,
  topic: Topic.nullable(),
  domain: z.string().nullable(),
  // Without the questions that name the own brand.
  asked: n,
  heard: n,
  last: n,
})
// Mentions of the own brand (domain null) and of every competitor in stretches of time, on request
// apart for every topic.
// provoked are the questions, as they were asked, that name the own brand themselves.
export async function voices(
  tx: Tx,
  s: Scope,
  r: Reader,
  origin: AnswerOrigin,
  by: Interval,
  provoked: readonly { prompt: string; question: string | null }[],
  apart = false,
) {
  const key = sql`date_trunc(${by},to_timestamp(a.measured_at/1000.0) AT TIME ZONE ${r.zone}::text)::date::text`
  const topic = apart
    ? sql`(SELECT t.topic FROM data.visibility_topic t WHERE t.workspace_id=${s.site} AND t.prompt=a.prompt)`
    : sql`NULL::text`
  const { rows } = await tx.execute(sql`WITH a AS MATERIALIZED (${picked(s, r, origin)}),
    provoked AS MATERIALIZED (SELECT x.prompt,x.question FROM jsonb_to_recordset(${JSON.stringify(provoked)}::jsonb) x(prompt uuid,question text)),
    w AS MATERIALIZED (SELECT a.answer,a.mentioned,a.measured_at,${key} AS key,${topic} AS topic,NOT EXISTS(SELECT FROM provoked p
        WHERE p.prompt=a.prompt AND p.question IS NOT DISTINCT FROM a.question) AS asked FROM a WHERE a.recent)
    SELECT w.key,w.topic,NULL::text AS domain,count(*) FILTER (WHERE w.asked) AS asked,
      count(*) FILTER (WHERE w.asked AND w.mentioned) AS heard,max(w.measured_at) AS last
    FROM w GROUP BY w.key,w.topic
    UNION ALL
    SELECT w.key,w.topic,m.domain,count(*) FILTER (WHERE w.asked),count(*) FILTER (WHERE w.asked),max(w.measured_at)
    FROM w JOIN data.visibility_mention m ON m.workspace_id=${s.site} AND m.answer=w.answer
    WHERE m.named AND NOT m.own GROUP BY w.key,w.topic,m.domain ORDER BY 1,2,3 NULLS FIRST`)
  return z.array(Voice).parse(rows)
}

const BrandQuestion = Prompt.pick({ text: true, market: true, language: true }).extend({
  id: DocumentId,
})
// Every stored question about a brand, watched or not.
export async function brandQuestions(tx: Tx, s: Scope, brand: string) {
  const { rows } =
    await tx.execute(sql`SELECT d.id,d.body->>'text' AS text,d.body->>'market' AS market,d.body->>'language' AS language
    FROM data.document d WHERE d.workspace_id=${s.site} AND d.kind='prompt' AND lower(d.body->>'brand')=lower(${brand})
    ORDER BY d.updated_at DESC,d.id`)
  return z.array(BrandQuestion).parse(rows)
}

export async function topics(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(
    sql`SELECT t.prompt,t.topic FROM data.visibility_topic t WHERE t.workspace_id=${s.site}`,
  )
  return new Map(
    z
      .array(z.object({ prompt: DocumentId, topic: Topic }))
      .parse(rows)
      .map((row) => [row.prompt, row.topic]),
  )
}

const Demand = z.object({
  topic: Topic.nullable(),
  searches: n.nullable(),
  keywords: n,
  measured: n,
})
// The monthly searches of the stored keywords that belong to a topic: those that carry its name in the
// keyword database, and those that are worded like one of its questions. Only in the country and
// language the topic is asked in, and each word once however many devices it is stored for. Reads what is
// stored and buys nothing. A keyword of a town has a volume of its own, which is part of the national one.
export async function demand(
  tx: Tx,
  s: Scope,
  asked: readonly { topic: string | null; text: string; market: string; language: string }[],
) {
  if (!asked.length) return []
  const { rows } = await tx.execute(sql`WITH asked AS MATERIALIZED (
      SELECT DISTINCT x.topic,lower(btrim(x.topic)) AS name,x.market,x.language,data.rank_fold(lower(x.text)) AS words
      FROM jsonb_to_recordset(${JSON.stringify(asked)}::jsonb) x(topic text,text text,market text,language text)),
    stored AS MATERIALIZED (SELECT k.id,k.normalized,k.market,k.language,lower(btrim(k.topic)) AS name,data.rank_fold(k.normalized) AS words
      FROM data.keyword k WHERE k.workspace_id=${s.site} AND k.location=''),
    chosen AS MATERIALIZED (
      SELECT a.topic,k.id,k.normalized,k.market,k.language FROM (SELECT DISTINCT topic,name,market,language FROM asked) a
        JOIN stored k ON k.name=a.name AND k.market=a.market AND k.language=a.language
      UNION
      SELECT a.topic,k.id,k.normalized,k.market,k.language FROM asked a
        JOIN stored k ON k.words=a.words AND k.market=a.market AND k.language=a.language),
    known AS MATERIALIZED (${knownMetrics(s, sql`ARRAY(SELECT c.id FROM chosen c)`)})
    SELECT w.topic,sum(w.volume)::bigint AS searches,count(*) AS keywords,count(w.volume) AS measured
    FROM (SELECT c.topic,(array_agg((m.value->>'volume')::bigint ORDER BY m.volume_at DESC NULLS LAST))[1] AS volume
      FROM chosen c LEFT JOIN known m ON m.keyword_id=c.id GROUP BY c.topic,c.normalized,c.market,c.language) w
    GROUP BY w.topic`)
  return z.array(Demand).parse(rows)
}
