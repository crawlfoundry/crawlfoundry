import { searchPosition } from './search-position.ts'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { Revision } from '@crawlfoundry/contracts/access'
import { Answer, DocumentId, Prompt } from '@crawlfoundry/contracts/documents'
import {
  AnswerOrigin,
  SharedExploration,
  Topic,
  VisibilityConsent,
  VisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { ordered, ownPlace } from './visibility-measurements.ts'

// Questions and answers as lists for programs. Built on the counted rows of visibility_evidence.sql
// like visibility-results.ts, but also for questions nobody watches. Row security decides which rows
// a connection sees.

const n = z.coerce.number().int().nonnegative()
const time = z.coerce.number().int().positive()

export type QuestionFilter = {
  ids?: readonly DocumentId[] | undefined
  text?: string | undefined
  topic?: string | undefined
  brand?: string | undefined
  market?: string | undefined
  language?: string | undefined
  tracked?: boolean | undefined
}
const chosen = (s: Scope, q: QuestionFilter) => sql`d.workspace_id=${s.site} AND d.kind='prompt'
  ${q.ids ? sql`AND d.id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(q.ids)}::jsonb))` : sql``}
  ${q.text ? sql`AND ${searchPosition(sql`d.body->>'text'`, q.text)}>0` : sql``}
  ${q.topic ? sql`AND lower(t.topic)=lower(${q.topic})` : sql``}
  ${q.brand ? sql`AND lower(btrim(d.body->>'brand'))=lower(btrim(${q.brand}))` : sql``}
  ${q.market ? sql`AND d.body->>'market'=${q.market}` : sql``}
  ${q.language ? sql`AND d.body->>'language'=${q.language}` : sql``}
  ${q.tracked === undefined ? sql`` : sql`AND d.body->>'tracked'=${String(q.tracked)}`}`
const questions = sql`data.document d LEFT JOIN data.visibility_topic t ON t.workspace_id=d.workspace_id AND t.prompt=d.id`

const Question = z.object({
  id: DocumentId,
  version: Revision,
  body: Prompt,
  topic: Topic.nullable(),
  latest: z.object({ assistants: n, mentioned: n, cited: n, measuredAt: time }).nullable(),
  total: n,
})
export type Question = z.infer<typeof Question>
export async function list(
  tx: Tx,
  s: Scope,
  filter: QuestionFilter,
  { by, desc, limit, offset }: { by: 'created' | 'text'; desc: boolean; limit: number; offset: number },
) {
  const direction = desc ? sql`DESC` : sql`ASC`
  const order = by === 'text' ? sql`lower(d.body->>'text')` : sql`d.created_at`
  const { rows } =
    await tx.execute(sql`WITH page AS (SELECT d.id,d.version,d.body,t.topic,count(*) OVER () AS total,
      row_number() OVER (ORDER BY ${order} ${direction},d.id) AS at
    FROM ${questions} WHERE ${chosen(s, filter)} ORDER BY at LIMIT ${limit} OFFSET ${offset})
    SELECT p.id,p.version,p.body,p.topic,p.total,(SELECT CASE WHEN count(*)>0 THEN jsonb_build_object('assistants',count(*),
        'mentioned',count(*) FILTER (WHERE a.mentioned),'cited',count(*) FILTER (WHERE a.cited),'measuredAt',max(a.measured_at)) END
      FROM (SELECT DISTINCT ON (lower(btrim(a.model))) a.mentioned,a.cited,a.measured_at FROM data.visibility_answer a
        WHERE a.workspace_id=${s.site} AND a.prompt=p.id AND a.mentioned IS NOT NULL
        ORDER BY lower(btrim(a.model)),a.measured_at DESC,a.answer) a) AS latest
    FROM page p ORDER BY p.at`)
  return z.array(Question).parse(rows)
}
// Only the IDs, to change what a filter matches.
export async function matching(tx: Tx, s: Scope, filter: QuestionFilter, most: number) {
  const { rows } = await tx.execute(sql`SELECT d.id FROM ${questions} WHERE ${chosen(s, filter)}
    ORDER BY d.created_at,d.id LIMIT ${most}`)
  return z
    .array(z.object({ id: DocumentId }))
    .parse(rows)
    .map(({ id }) => id)
}

const AnswerRow = z.object({
  id: DocumentId,
  prompt: DocumentId,
  question: Prompt.shape.text,
  provider: VisibilityProvider.nullable(),
  model: Answer.shape.model,
  origin: AnswerOrigin,
  measuredAt: time,
  mentioned: z.boolean().nullable(),
  cited: z.boolean().nullable(),
  rank: z.int().nullable(),
  competitors: z.array(z.string()),
  excerpt: z.string(),
  characters: n,
  total: n,
})
export type AnswerFilter = {
  prompt?: DocumentId | undefined
  provider?: VisibilityProvider | undefined
  origin?: AnswerOrigin | undefined
  mentioned?: boolean | undefined
  since: number
  until: number
}
// Stored answers, newest first, with the part of the text that stands around the brand.
export async function answers(
  tx: Tx,
  s: Scope,
  q: AnswerFilter,
  { limit, offset }: { limit: number; offset: number },
) {
  const known = await ordered(tx, s)
  const { rows } =
    await tx.execute(sql`WITH page AS (SELECT a.answer,a.prompt,a.provider,a.model,a.origin,a.measured_at,a.mentioned,a.cited,count(*) OVER () AS total,
      row_number() OVER (ORDER BY a.measured_at DESC,a.answer) AS at
    FROM data.visibility_answer a WHERE a.workspace_id=${s.site} AND a.measured_at>=${q.since} AND a.measured_at<${q.until}
      ${q.prompt ? sql`AND a.prompt=${q.prompt}` : sql``} ${q.provider ? sql`AND a.provider=${q.provider}` : sql``}
      ${q.origin ? sql`AND a.origin=${q.origin}` : sql``} ${q.mentioned === undefined ? sql`` : sql`AND a.mentioned=${q.mentioned}`}
    ORDER BY at LIMIT ${limit} OFFSET ${offset})
    SELECT p.answer AS id,p.prompt,q.body->>'text' AS question,p.provider,p.model,p.origin,p.measured_at AS "measuredAt",p.mentioned,p.cited,
      CASE WHEN p.mentioned THEN coalesce((d.body->>'mentionRank')::integer,${ownPlace(s, known, sql`p.answer`)}) END AS rank,
      ARRAY(SELECT m.domain FROM data.visibility_mention m WHERE m.workspace_id=${s.site} AND m.answer=p.answer AND m.named AND NOT m.own
        ORDER BY m.domain) AS competitors,
      substr(d.body->>'response',CASE WHEN p.mentioned THEN greatest(1,${searchPosition(sql`d.body->>'response'`, sql`q.body->>'brand'`)}-80) ELSE 1 END,280) AS excerpt,
      length(d.body->>'response') AS characters,p.total
    FROM page p JOIN data.document d ON d.workspace_id=${s.site} AND d.id=p.answer
      JOIN data.document q ON q.workspace_id=${s.site} AND q.id=p.prompt ORDER BY p.at`)
  return z.array(AnswerRow).parse(rows)
}

// Answers that exist but stay in the app, by assistant, or a single one. Nothing for a person.
const Withheld = z.array(z.object({ provider: VisibilityProvider.nullable(), answers: n }))
export async function withheld(
  tx: Tx,
  s: Scope,
  since: number | null,
  until: number | null,
  only: DocumentId | null = null,
) {
  const { rows } = await tx.execute(
    sql`SELECT provider,answers FROM data.visibility_withheld(${s.site},${since},${until},${only})`,
  )
  return Withheld.parse(rows)
}

const Explorations = z.object({ total: n, items: z.array(SharedExploration) })
export async function explorations(tx: Tx, s: Scope, term: string, limit: number, offset: number) {
  const { rows } = await tx.execute(
    sql`SELECT data.explorations(${s.site},${term},${limit}::integer,${offset}::integer) AS value`,
  )
  return Explorations.parse(rows[0]?.value)
}

const PaidSchedule = z.object({
  id: z.uuid(),
  name: z.string(),
  // Watched questions the next run reads.
  questions: n,
  // Null: nobody confirmed a limit, so it never runs.
  limitCents: z.int().nullable(),
  agreed: VisibilityConsent,
})
// The running paid schedules of a website. Each asks at every run what is watched then.
export async function schedules(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(
    sql`SELECT id,name,questions,limit_cents AS "limitCents",agreed FROM jobs.visibility_schedules(${s.site})`,
  )
  return z.array(PaidSchedule).parse(rows)
}

// The website an AI check was asked for, null when it belongs to none.
export async function checkHome(tx: Tx, team: string, number: number) {
  const { rows } = await tx.execute(sql`SELECT data.ai_check_home(${team},${number}) AS home`)
  return z.uuid().nullable().parse(rows[0]?.home)
}
// Orders that ask the same question for this website right now.
export async function checksRunning(tx: Tx, team: string, asked: object) {
  const { rows } = await tx.execute(
    sql`SELECT data.running_questions(${team},${JSON.stringify(asked)}::jsonb) AS orders`,
  )
  return z.array(z.uuid()).parse(rows[0]?.orders)
}
// What the limits of the website still leave in cents, null without a limit.
export async function checkRoom(tx: Tx, team: string, site: string) {
  const { rows } = await tx.execute(sql`SELECT jobs.check_room(${team},${site}) AS cents`)
  return z.coerce.number().int().nullable().parse(rows[0]?.cents)
}
// Whether the answers of a check may leave on this way.
export async function checkShared(tx: Tx, team: string, number: number) {
  const { rows } = await tx.execute(sql`SELECT data.ai_check_shared(${team},${number}) AS shared`)
  return rows[0]?.shared === true
}
export async function checksWithheld(tx: Tx, team: string, numbers: number[]) {
  const { rows } =
    await tx.execute(sql`SELECT EXISTS(SELECT FROM unnest(${sql.param(numbers)}::integer[]) n
    WHERE NOT data.ai_check_shared(${team},n)) AS withheld`)
  return rows[0]?.withheld === true
}
