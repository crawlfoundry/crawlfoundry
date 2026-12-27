import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { Revision } from '@crawlfoundry/contracts/access'
import { DocumentId, Prompt } from '@crawlfoundry/contracts/documents'
import {
  CitationOwner,
  citationQuestionLimit,
  type CitationKind,
  type CitationView,
} from '@crawlfoundry/contracts/visibility-citations'
import { AssistantKey, type MeasuredSourceSort } from '@crawlfoundry/contracts/visibility-measured'
import { VisibilityGap } from '@crawlfoundry/contracts/visibility-schedule'
import { MeasurementId } from '@crawlfoundry/contracts/visibility-summary'
import { Topic } from '@crawlfoundry/contracts/visibility'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { searchPosition } from './search-position.ts'
import { counted, places, speaker, Who, type Pair } from './visibility-measurements.ts'
import { websites, type KnownSite, type Reader } from './visibility-summary.ts'

// Sources, topics and questions of the measurements in visibility-measurements.ts.

const n = z.coerce.number().int().nonnegative()
const time = z.coerce.number().int().positive()
type Chosen = { now: Pair['now']; before: Pair['before'] | null }
const ids = (list: readonly string[]) =>
  sql`(SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(list)}::jsonb))`

const Speaker = z.object({ id: AssistantKey, ...Who }).omit({ who: true })
// Every assistant of the current measurement.
const speakers = (
  now: MeasurementId,
) => sql`(SELECT coalesce(jsonb_agg(x ORDER BY x.answers DESC,x.id),'[]')
  FROM (SELECT c.who AS id,(array_agg(c.provider))[1] AS provider,(array_agg(c.model ORDER BY c.measured_at DESC))[1] AS model,
      min(c.origin) AS origin,count(*) AS answers FROM counted c WHERE c.point=${now} GROUP BY c.who) x)`
// The same question at the same assistant in both measurements. Needs a CTE of these answers.
const pairs = (from: 'counted' | 'chosen', { now, before }: Chosen) => sql`
  both_times AS MATERIALIZED (SELECT c.answer,o.answer AS earlier,c.prompt,c.who,c.mentioned,o.mentioned AS was_mentioned
    FROM ${sql.identifier(from)} c JOIN ${sql.identifier(from)} o ON o.prompt=c.prompt AND o.question=c.question AND o.who=c.who
    WHERE c.point=${now} AND o.point=${before}::text)`

export type SourceChoice = {
  assistant?: string | undefined
  kind?: CitationKind | undefined
  view: CitationView
  known: readonly KnownSite[]
}
export type SourceListing = SourceChoice & {
  owner?: CitationOwner | undefined
  domain?: string | undefined
  text: string
  sort: MeasuredSourceSort
  descending: boolean
  items?: readonly string[] | undefined
}
const kindOf = (kind: CitationKind | undefined) =>
  kind ? sql`HAVING bool_or(l.kind='cited')=${kind === 'cited'}` : sql``
const linked = (s: Scope, r: Reader, q: SourceChoice) => sql`${counted(s, r)},
  chosen AS MATERIALIZED (SELECT c.* FROM counted c WHERE ${q.assistant ? sql`c.who=${q.assistant}` : sql`true`}),
  link AS MATERIALIZED (SELECT c.answer,c.point,x.host,x.domain,x.page,x.kind,x.url,x.place
    FROM chosen c JOIN data.visibility_citation x ON x.workspace_id=${s.site} AND x.answer=c.answer),
  website AS MATERIALIZED (${websites(q.known)})`
const itemOf = (view: CitationView) => (view === 'pages' ? sql`l.page` : sql`w.site`)

const Used = { answers: n, cited: n, read: n }
const Row = z.object({
  item: z.string(),
  domain: z.string(),
  owner: CitationOwner,
  ...Used,
  questions: n,
  moved: z.number(),
  assistants: z.record(AssistantKey, n),
})
const Listed = z.object({
  assistants: z.array(Speaker.extend({ answers: n })),
  answers: n,
  pairs: n,
  groups: z.record(z.string(), z.object({ answers: n, moved: z.number() })),
  points: z.array(z.object({ point: MeasurementId, answers: n, own: n, rival: n, other: n })),
  counts: z.record(z.string(), n),
  total: n,
  rows: z.array(Row),
  ids: z.array(z.uuid()),
})
const columns = {
  item: sql`i.item`,
  owner: sql`array_position(ARRAY['own','rival','other'],i.owner)`,
  answers: sql`i.answers`,
  questions: sql`i.questions`,
  change: sql`i.moved`,
}
// An answer counts once for each page or website, however many links it has. change weighs every
// pair of question and assistant the same, only those answered both times.
export async function sources(
  tx: Tx,
  s: Scope,
  r: Reader,
  time: Chosen,
  q: SourceListing,
  { limit, offset, answers = false }: { limit: number; offset: number; answers?: boolean },
) {
  const { sort } = q
  const column = sort in columns ? columns[sort as keyof typeof columns] : sql`i.chosen`
  const wanted = q.items
    ? sql`i.item IN (SELECT value FROM jsonb_array_elements_text(${JSON.stringify(q.items)}::jsonb))`
    : sql`true`
  const group = sql`${wanted} AND ${q.owner ? sql`i.owner=${q.owner}` : sql`true`}`
  const { rows } = await tx.execute(sql`WITH ${linked(s, r, q)},${pairs('chosen', time)},
    weight AS MATERIALIZED (SELECT b.answer,100.0/count(*) OVER () AS part FROM both_times b
      UNION ALL SELECT b.earlier,-100.0/count(*) OVER () FROM both_times b),
    grouped AS MATERIALIZED (SELECT l.answer,l.point,w.owner FROM link l JOIN website w ON w.host=l.host
      GROUP BY l.answer,l.point,w.owner ${kindOf(q.kind)}),
    hit AS MATERIALIZED (SELECT l.answer,l.point,${itemOf(q.view)} AS item,w.site,w.owner,bool_or(l.kind='cited') AS cited
      FROM link l JOIN website w ON w.host=l.host
      WHERE l.point IN (${time.now},${time.before}::text) ${q.domain ? sql`AND w.site=${q.domain}` : sql``}
      GROUP BY 1,2,3,4,5 ${kindOf(q.kind)}),
    item AS MATERIALIZED (SELECT i.item,i.site,i.owner,count(*) FILTER (WHERE c.point=${time.now}) AS answers,
        count(*) FILTER (WHERE c.point=${time.now} AND i.cited) AS cited,
        count(DISTINCT c.prompt) FILTER (WHERE c.point=${time.now}) AS questions,coalesce(sum(g.part),0) AS moved,
        ${sort.startsWith('by:') ? sql`count(*) FILTER (WHERE c.point=${time.now} AND c.who=${sort.slice(3)})` : sql`0`} AS chosen
      FROM hit i JOIN chosen c ON c.answer=i.answer LEFT JOIN weight g ON g.answer=i.answer
      WHERE ${q.text ? sql`${searchPosition(sql`i.item`, q.text)}>0` : sql`true`}
      GROUP BY i.item,i.site,i.owner HAVING count(*) FILTER (WHERE c.point=${time.now})>0),
    shown AS MATERIALIZED (SELECT i.*,row_number() OVER (ORDER BY ${column} ${q.descending ? sql`DESC` : sql`ASC`},i.answers DESC,i.item) AS place
      FROM item i WHERE ${group} ORDER BY place LIMIT ${limit} OFFSET ${offset}),
    behind AS MATERIALIZED (SELECT v.item,c.who,c.answer FROM shown v JOIN hit i ON i.item=v.item AND i.point=${time.now}
      JOIN chosen c ON c.answer=i.answer),
    by_who AS (SELECT b.item,b.who,count(*) AS answers FROM behind b GROUP BY b.item,b.who)
    SELECT ${speakers(time.now)} AS assistants,(SELECT count(*) FROM chosen c WHERE c.point=${time.now}) AS answers,
      (SELECT count(*) FROM both_times) AS pairs,
      (SELECT coalesce(jsonb_object_agg(x.owner,jsonb_build_object('answers',x.answers,'moved',x.moved)),'{}')
        FROM (SELECT g.owner,count(*) FILTER (WHERE g.point=${time.now}) AS answers,coalesce(sum(p.part),0) AS moved
          FROM grouped g LEFT JOIN weight p ON p.answer=g.answer GROUP BY g.owner) x) AS groups,
      (SELECT coalesce(jsonb_agg(x),'[]') FROM (SELECT c.point,count(*) AS answers,
          count(*) FILTER (WHERE EXISTS(SELECT FROM grouped g WHERE g.answer=c.answer AND g.owner='own')) AS own,
          count(*) FILTER (WHERE EXISTS(SELECT FROM grouped g WHERE g.answer=c.answer AND g.owner='rival')) AS rival,
          count(*) FILTER (WHERE EXISTS(SELECT FROM grouped g WHERE g.answer=c.answer AND g.owner='other')) AS other
        FROM chosen c GROUP BY c.point) x) AS points,
      (SELECT coalesce(jsonb_object_agg(z.owner,z.total),'{}') FROM (SELECT i.owner,count(*) AS total FROM item i GROUP BY i.owner) z) AS counts,
      (SELECT count(*) FROM item i WHERE ${group}) AS total,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('item',v.item,'domain',v.site,'owner',v.owner,'answers',v.answers,'cited',v.cited,
          'read',v.answers-v.cited,'questions',v.questions,'moved',v.moved,
          'assistants',(SELECT jsonb_object_agg(b.who,b.answers) FROM by_who b WHERE b.item=v.item)) ORDER BY v.place),'[]')
        FROM shown v) AS rows,
      ${answers ? sql`(SELECT coalesce(jsonb_agg(DISTINCT b.answer),'[]') FROM behind b)` : sql`'[]'::jsonb`} AS ids`)
  return Listed.parse(rows[0])
}

const Behind = z.object({
  assistants: z.array(Speaker.extend({ answers: n })),
  points: z.array(z.object({ point: MeasurementId, answers: n, linked: n })),
  found: z
    .object({ domain: z.string(), owner: CitationOwner, url: z.string().nullable(), ...Used })
    .nullable(),
  total: n,
  questions: z.array(
    z.object({
      prompt: DocumentId,
      question: z.string().nullable(),
      of: n,
      answers: z.array(z.object({ id: DocumentId, assistant: AssistantKey, cited: z.boolean() })),
    }),
  ),
})
// The questions behind one page or website, most answers first.
export async function source(
  tx: Tx,
  s: Scope,
  r: Reader,
  now: MeasurementId,
  q: SourceChoice,
  item: string,
) {
  const { rows } = await tx.execute(sql`WITH ${linked(s, r, q)},
    hit AS MATERIALIZED (SELECT l.answer,l.point,w.site,w.owner,bool_or(l.kind='cited') AS cited,
        (array_agg(l.url ORDER BY l.place))[1] AS url
      FROM link l JOIN website w ON w.host=l.host WHERE ${itemOf(q.view)}=${item} GROUP BY 1,2,3,4 ${kindOf(q.kind)}),
    recent AS MATERIALIZED (SELECT c.*,h.answer IS NOT NULL AS hit,h.cited AS linked,h.site,h.owner,h.url
      FROM chosen c LEFT JOIN hit h ON h.answer=c.answer WHERE c.point=${now}),
    asked AS (SELECT c.prompt,c.question,count(*) AS of,count(*) FILTER (WHERE c.hit) AS hits,
        jsonb_agg(jsonb_build_object('id',c.answer,'assistant',c.who,'cited',c.linked) ORDER BY c.who) FILTER (WHERE c.hit) AS answers
      FROM recent c GROUP BY c.prompt,c.question HAVING bool_or(c.hit))
    SELECT ${speakers(now)} AS assistants,
      (SELECT coalesce(jsonb_agg(x),'[]') FROM (SELECT c.point,count(*) AS answers,count(h.answer) AS linked
        FROM chosen c LEFT JOIN hit h ON h.answer=c.answer GROUP BY c.point) x) AS points,
      (SELECT to_jsonb(x) FROM (SELECT min(c.site) AS domain,min(c.owner) AS owner,
          ${q.view === 'pages' ? sql`(array_agg(c.url ORDER BY c.measured_at DESC,c.answer))[1]` : sql`NULL`} AS url,
          count(*) AS answers,count(*) FILTER (WHERE c.linked) AS cited,count(*) FILTER (WHERE NOT c.linked) AS read
        FROM recent c WHERE c.hit HAVING count(*)>0) x) AS found,
      (SELECT count(*) FROM asked) AS total,
      (SELECT coalesce(jsonb_agg(to_jsonb(x)-'hits' ORDER BY x.hits DESC,x.question,x.prompt),'[]')
        FROM (SELECT a.* FROM asked a ORDER BY a.hits DESC,a.question,a.prompt LIMIT ${citationQuestionLimit}) x) AS questions`)
  return Behind.parse(rows[0])
}

const topic = Topic.nullable()
const Named = { topic, domain: z.string(), own: z.boolean() }
const Topics = z.object({
  cells: z.array(z.object({ point: MeasurementId, topic, answers: n, mentioned: n, cited: n })),
  brands: z.array(z.object({ point: MeasurementId, ...Named, mentioned: n })),
  pairs: z.array(z.object({ topic, pairs: n })),
  steps: z.array(z.object({ ...Named, moved: z.int() })),
})
// The answers of every topic in every measurement and the brands they name.
export async function topics(
  tx: Tx,
  s: Scope,
  r: Reader,
  time: Chosen & { assistant?: string | undefined },
) {
  const { rows } = await tx.execute(sql`WITH ${counted(s, r)},
    chosen AS MATERIALIZED (SELECT c.* FROM counted c WHERE ${time.assistant ? sql`c.who=${time.assistant}` : sql`true`}),
    ${pairs('chosen', time)},
    theme AS MATERIALIZED (SELECT t.prompt,t.topic FROM data.visibility_topic t WHERE t.workspace_id=${s.site}),
    placed AS MATERIALIZED (SELECT c.answer,c.point,c.mentioned,c.cited,t.topic FROM chosen c LEFT JOIN theme t ON t.prompt=c.prompt),
    brand AS MATERIALIZED (SELECT p.answer,p.point,p.topic,m.domain,m.own FROM placed p
      JOIN data.visibility_mention m ON m.workspace_id=${s.site} AND m.answer=p.answer WHERE m.named),
    step AS (SELECT b.answer,1 AS side,b.prompt FROM both_times b UNION ALL SELECT b.earlier,-1,b.prompt FROM both_times b)
    SELECT (SELECT coalesce(jsonb_agg(x),'[]') FROM (SELECT p.point,p.topic,count(*) AS answers,
          count(*) FILTER (WHERE p.mentioned) AS mentioned,count(*) FILTER (WHERE p.cited) AS cited
        FROM placed p GROUP BY p.point,p.topic) x) AS cells,
      (SELECT coalesce(jsonb_agg(x),'[]') FROM (SELECT b.point,b.topic,b.domain,b.own,count(*) AS mentioned
        FROM brand b GROUP BY b.point,b.topic,b.domain,b.own) x) AS brands,
      (SELECT coalesce(jsonb_agg(x),'[]') FROM (SELECT t.topic,count(*) AS pairs
        FROM both_times b LEFT JOIN theme t ON t.prompt=b.prompt GROUP BY t.topic) x) AS pairs,
      (SELECT coalesce(jsonb_agg(x),'[]') FROM (SELECT b.topic,b.domain,b.own,sum(e.side) AS moved
        FROM step e JOIN brand b ON b.answer=e.answer GROUP BY b.topic,b.domain,b.own) x) AS steps`)
  return Topics.parse(rows[0])
}

const Question = z.object({
  id: DocumentId,
  version: Revision,
  body: Prompt,
  topic,
})
export async function questions(
  tx: Tx,
  s: Scope,
  q: {
    prompts?: readonly DocumentId[] | undefined
    tracked: boolean
    topic?: string | null | undefined
    text: string
  },
) {
  const { rows } = await tx.execute(sql`SELECT d.id,d.version,d.body,t.topic FROM data.document d
    LEFT JOIN data.visibility_topic t ON t.workspace_id=d.workspace_id AND t.prompt=d.id
    WHERE d.workspace_id=${s.site} AND d.kind='prompt'
      AND ${q.prompts ? sql`d.id IN ${ids(q.prompts)}` : sql`d.body->>'tracked'=${String(q.tracked)}`}
      AND ${q.topic === undefined ? sql`true` : q.topic === null ? sql`t.topic IS NULL` : sql`lower(t.topic)=lower(${q.topic})`}
      AND ${q.text ? sql`${searchPosition(sql`d.body->>'text'`, q.text)}>0` : sql`true`}
    ORDER BY d.created_at DESC,d.id`)
  return z.array(Question).parse(rows)
}

const Placed = z.object({
  id: DocumentId,
  at: time,
  mentioned: z.boolean(),
  cited: z.boolean(),
  rank: z.int().positive().nullable(),
})
const Cells = z.object({
  latest: z.array(
    z.object({
      ...Placed.shape,
      prompt: DocumentId,
      ...Who,
      provisional: z.boolean(),
      counted: z.boolean(),
      before: Placed.nullable(),
    }),
  ),
  points: z.array(z.object({ prompt: DocumentId, point: MeasurementId, answers: n, mentioned: n })),
  track: z.array(z.object({ ...Placed.shape, point: MeasurementId, ...Who })),
})
export type LatestAnswer = z.infer<typeof Cells>['latest'][number]
// The newest answer of every assistant to these questions, also from the run on its way, and the
// answer it is compared with. track: every answer of every measurement.
export async function answers(
  tx: Tx,
  s: Scope,
  r: Reader,
  pair: { now: MeasurementId | null; before: MeasurementId | null },
  {
    prompts,
    ordered,
    run,
    track,
  }: { prompts: readonly DocumentId[]; ordered: boolean; run: string | undefined; track: boolean },
) {
  // name: a row of answers. It stands beside the row of place that belongs to it.
  const placed = (name: string, at: string) => {
    const [row, place] = [sql.identifier(name), sql.identifier(at)]
    return sql`jsonb_build_object('id',${row}.answer,'at',${row}.measured_at,'mentioned',${row}.mentioned,
      'cited',${row}.cited,'rank',${place}.place)`
  }
  const { rows } = await tx.execute(sql`WITH ${counted(s, r)},
    latest AS MATERIALIZED (SELECT DISTINCT ON (a.prompt,${speaker}) a.answer,a.prompt,a.question,${speaker} AS who,a.provider,
        a.model,a.origin,a.measured_at,a.mentioned,a.cited,a.run IS NOT DISTINCT FROM ${run ?? null}::uuid AND a.run IS NOT NULL AS provisional
      FROM data.visibility_answer a WHERE a.workspace_id=${s.site} AND a.prompt IN ${ids(prompts)}
        AND a.measured_at>=${r.since} AND a.measured_at<${r.until} AND a.mentioned IS NOT NULL
      ORDER BY a.prompt,${speaker},a.measured_at DESC,a.answer),
    earlier AS MATERIALIZED (SELECT l.answer AS later,c.* FROM latest l JOIN counted c ON c.prompt=l.prompt AND c.question=l.question
        AND c.who=l.who AND c.answer<>l.answer
      WHERE c.point=CASE WHEN l.provisional THEN ${pair.now}::text ELSE ${pair.before}::text END
        AND (l.provisional OR EXISTS(SELECT FROM counted k WHERE k.answer=l.answer AND k.point=${pair.now}::text))),
    followed AS MATERIALIZED (SELECT c.* FROM counted c WHERE ${track} AND c.prompt IN ${ids(prompts)}),
    place AS MATERIALIZED (SELECT p.answer,p.place FROM (${places(s, ordered)} AND m.answer IN (SELECT l.answer FROM latest l
      UNION SELECT e.answer FROM earlier e UNION SELECT f.answer FROM followed f)) p WHERE p.own)
    SELECT (SELECT coalesce(jsonb_agg(${placed('l', 'lp')}||jsonb_build_object('prompt',l.prompt,'who',l.who,'provider',l.provider,
          'model',l.model,'origin',l.origin,'provisional',l.provisional,'counted',c.answer IS NOT NULL,
          'before',CASE WHEN e.answer IS NOT NULL THEN ${placed('e', 'ep')} END)),'[]')
        FROM latest l LEFT JOIN place lp ON lp.answer=l.answer LEFT JOIN earlier e ON e.later=l.answer
          LEFT JOIN place ep ON ep.answer=e.answer LEFT JOIN counted c ON c.answer=l.answer AND c.point=${pair.now}::text) AS latest,
      (SELECT coalesce(jsonb_agg(x),'[]') FROM (SELECT c.prompt,c.point,count(*) AS answers,count(*) FILTER (WHERE c.mentioned) AS mentioned
        FROM counted c WHERE c.prompt IN ${ids(prompts)} GROUP BY c.prompt,c.point) x) AS points,
      (SELECT coalesce(jsonb_agg(${placed('f', 'fp')}||jsonb_build_object('point',f.point,'who',f.who,'provider',f.provider,
          'model',f.model,'origin',f.origin) ORDER BY f.who),'[]')
        FROM followed f LEFT JOIN place fp ON fp.answer=f.answer) AS track`)
  return Cells.parse(rows[0])
}

const Request = z.object({
  prompt: DocumentId,
  ...Who,
  state: z.enum(['waiting', 'sending', 'ordered', 'delivered', 'failed', 'not_asked', 'unresolved']),
  reason: VisibilityGap.nullable(),
  answer: DocumentId.nullable(),
  started: time,
  // Null: the answer was removed again.
  counted: z.boolean().nullable(),
})
export type LatestRequest = z.infer<typeof Request>
// The newest request of a run for each question and assistant, answered or not.
export async function requests(tx: Tx, s: Scope, r: Reader, prompts: readonly DocumentId[]) {
  const { rows } =
    await tx.execute(sql`SELECT a.prompt,${speaker} AS who,a.provider,a.model,a.origin,a.state,a.reason,
      a.answer,a.measured_at AS started,(SELECT v.mentioned IS NOT NULL FROM data.visibility_answer v
        WHERE v.workspace_id=${s.site} AND v.answer=a.answer) AS counted
    FROM data.visibility_latest_requests(${s.site},${r.since},${r.until}) a WHERE a.prompt IN ${ids(prompts)}`)
  return z.array(Request).parse(rows)
}
