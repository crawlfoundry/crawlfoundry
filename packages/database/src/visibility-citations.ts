import { searchPosition } from './search-position.ts'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { Day } from '@crawlfoundry/contracts/analytics'
import { Answer, DocumentId } from '@crawlfoundry/contracts/documents'
import { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import {
  Assistant,
  citationQuestionLimit,
  CitationOwner,
  type CitationKind,
  type CitationSort,
  type CitationView,
} from '@crawlfoundry/contracts/visibility-citations'
import type { AnswerOrigin } from '@crawlfoundry/contracts/visibility-summary'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { drawn, picked, websites, type KnownSite, type Reader } from './visibility-summary.ts'

// The pages and websites of the links in the counted answers. One answer counts once for each of
// them, however many links it has.

const n = z.coerce.number().int().nonnegative()
const time = z.coerce.number().int().positive()

export type Selection = {
  origin: AnswerOrigin
  source?: string | undefined
  mentioned?: boolean | undefined
  kind: CitationKind
  view: CitationView
  known: readonly KnownSite[]
}
export type Listing = Selection & {
  owner?: CitationOwner | undefined
  text: string
  sort: CitationSort
  descending: boolean
  items?: readonly string[] | undefined
}

const shared = (s: Scope, r: Reader, q: Selection) => sql`
  a AS MATERIALIZED (${picked(s, r, q.origin, q.source, q.mentioned)}),
  link AS MATERIALIZED (SELECT DISTINCT c.answer,c.host,c.domain,${q.view === 'pages' ? sql`c.page` : sql`NULL::text`} AS page
    FROM a JOIN data.visibility_citation c ON c.workspace_id=${s.site} AND c.answer=a.answer WHERE c.kind=${q.kind}),
  website AS MATERIALIZED (${websites(q.known)}),
  hit AS MATERIALIZED (SELECT DISTINCT l.answer,${q.view === 'pages' ? sql`l.page` : sql`w.site`} AS item,w.site,w.owner
    FROM link l JOIN website w ON w.host=l.host)`

// Every pair of question and assistant measured in both periods weighs the same, however often it
// was measured. A question without its stored text cannot be proven to be the same one.
const comparable = sql`
  pair AS MATERIALIZED (SELECT a.prompt,a.question,a.who,count(*) FILTER (WHERE a.recent) AS now_n,
      count(*) FILTER (WHERE NOT a.recent) AS then_n FROM a GROUP BY a.prompt,a.question,a.who),
  both_times AS MATERIALIZED (SELECT p.*,count(*) OVER () AS pairs FROM pair p
    WHERE p.now_n>0 AND p.then_n>0 AND p.question IS NOT NULL),
  weighed AS MATERIALIZED (SELECT a.answer,a.prompt,a.who,a.measured_at,a.recent,
      CASE WHEN b.pairs IS NULL THEN 0 WHEN a.recent THEN 1.0/b.now_n/b.pairs ELSE -1.0/b.then_n/b.pairs END::float8 AS weight
    FROM a LEFT JOIN both_times b ON b.prompt=a.prompt AND b.question=a.question AND b.who=a.who)`

const matching = (text: string) => (text ? sql`${searchPosition(sql`i.item`, text)}>0` : sql`true`)

const items = (q: Listing) => sql`
  item AS MATERIALIZED (SELECT i.item,i.site,i.owner,count(*) FILTER (WHERE w.recent) AS answers,
      count(DISTINCT w.prompt) FILTER (WHERE w.recent) AS questions,max(w.measured_at) FILTER (WHERE w.recent) AS last,
      sum(w.weight)*100 AS moved,
      ${q.sort.startsWith('by:') ? sql`count(*) FILTER (WHERE w.recent AND w.who=${q.sort.slice(3)})` : sql`0`} AS chosen
    FROM hit i JOIN weighed w ON w.answer=i.answer WHERE ${matching(q.text)}
    GROUP BY i.item,i.site,i.owner HAVING count(*) FILTER (WHERE w.recent)>0)`

const columns = {
  item: sql`i.item`,
  owner: sql`array_position(ARRAY['own','rival','other'],i.owner)`,
  answers: sql`i.answers`,
  questions: sql`i.questions`,
  last: sql`i.last`,
}
const order = ({ sort, descending }: Listing) => {
  const column = sort in columns ? columns[sort as keyof typeof columns] : sql`i.chosen`
  return sql`${column} ${descending ? sql`DESC` : sql`ASC`},i.answers DESC,i.item`
}

const Row = z.object({
  item: z.string(),
  domain: z.string(),
  owner: CitationOwner,
  answers: n,
  questions: n,
  last: time,
  moved: z.number(),
  sources: z.record(Assistant, n),
})
const Source = z.object({
  id: Assistant,
  provider: VisibilityProvider.nullable(),
  model: Answer.shape.model,
  answers: n,
})
const Groups = z.record(z.string(), z.object({ answers: n, moved: z.number() }))
const Result = z.object({
  answers: n,
  answered: n,
  sources: z.array(Source),
  pairs: n,
  common: n,
  before: z.boolean(),
  groups: Groups,
  points: z.array(
    z.object({
      run: z.uuid().nullable(),
      day: Day,
      at: time,
      answers: n,
      own: n,
      rival: n,
      other: n,
    }),
  ),
  counts: z.record(z.string(), n),
  total: n,
  as_of: time.nullable(),
  rows: z.array(Row),
  ids: z.array(z.uuid()),
})

export async function list(
  tx: Tx,
  s: Scope,
  r: Reader,
  q: Listing,
  { limit, offset, ids = false }: { limit: number; offset: number; ids?: boolean },
) {
  const wanted = q.items
    ? sql`i.item IN (SELECT value FROM jsonb_array_elements_text(${JSON.stringify(q.items)}::jsonb))`
    : sql`true`
  const group = q.owner ? sql`i.owner=${q.owner} AND ${wanted}` : wanted
  const { rows } = await tx.execute(sql`WITH ${shared(s, r, q)},${comparable},${items(q)},
    source AS (SELECT a.who AS id,(array_agg(a.provider ORDER BY a.measured_at DESC))[1] AS provider,
        (array_agg(a.model ORDER BY a.measured_at DESC))[1] AS model,count(*) AS answers
      FROM ${q.source === undefined ? sql`a` : sql`(${picked(s, r, q.origin, undefined, q.mentioned)}) a`} WHERE a.recent GROUP BY a.who),
    linked AS MATERIALIZED (SELECT DISTINCT i.answer,i.owner FROM hit i),
    grouped AS (SELECT g.owner,count(*) FILTER (WHERE w.recent) AS answers,sum(w.weight)*100 AS moved
      FROM linked g JOIN weighed w ON w.answer=g.answer GROUP BY g.owner),
    ${drawn(s, r)},
    marked AS (SELECT w.answer,w.place AS run,w.measured_at,w.day,
        EXISTS(SELECT FROM linked g WHERE g.answer=w.answer AND g.owner='own') AS own,
        EXISTS(SELECT FROM linked g WHERE g.answer=w.answer AND g.owner='rival') AS rival,
        EXISTS(SELECT FROM linked g WHERE g.answer=w.answer AND g.owner='other') AS other
      FROM drawn w),
    point AS (SELECT m.run,min(m.day)::text AS day,min(m.measured_at) AS at,count(*) AS answers,
        count(*) FILTER (WHERE m.own) AS own,count(*) FILTER (WHERE m.rival) AS rival,count(*) FILTER (WHERE m.other) AS other
      FROM marked m GROUP BY m.run,CASE WHEN m.run IS NULL THEN m.day END),
    shown AS MATERIALIZED (SELECT i.*,row_number() OVER (ORDER BY ${order(q)}) AS place FROM item i WHERE ${group}
      ORDER BY place LIMIT ${limit} OFFSET ${offset}),
    by_source AS (SELECT t.item,t.who,count(*) AS answers FROM (SELECT i.item,w.who FROM shown v JOIN hit i ON i.item=v.item
        JOIN weighed w ON w.answer=i.answer WHERE w.recent) t GROUP BY t.item,t.who)
    SELECT (SELECT count(*) FROM a WHERE a.recent) AS answers,
      (SELECT count(DISTINCT a.prompt) FROM a WHERE a.recent) AS answered,
      (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.answers DESC,x.id),'[]') FROM source x) AS sources,
      (SELECT count(*) FROM pair) AS pairs,(SELECT count(*) FROM both_times) AS common,
      EXISTS(SELECT FROM pair p WHERE p.then_n>0) AS before,
      (SELECT coalesce(jsonb_object_agg(g.owner,jsonb_build_object('answers',g.answers,'moved',g.moved)),'{}') FROM grouped g) AS groups,
      (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.at,p.run),'[]') FROM point p) AS points,
      (SELECT coalesce(jsonb_object_agg(z.owner,z.total),'{}') FROM (SELECT i.owner,count(*) AS total FROM item i GROUP BY i.owner) z) AS counts,
      (SELECT count(*) FROM item i WHERE ${group}) AS total,
      (SELECT max(a.measured_at) FROM a WHERE a.recent) AS as_of,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('item',v.item,'domain',v.site,'owner',v.owner,'answers',v.answers,
          'questions',v.questions,'last',v.last,'moved',v.moved,
          'sources',(SELECT jsonb_object_agg(b.who,b.answers) FROM by_source b WHERE b.item=v.item)) ORDER BY v.place),'[]')
        FROM shown v) AS rows,
      ${
        ids
          ? sql`(SELECT coalesce(jsonb_agg(DISTINCT i.answer),'[]') FROM shown v JOIN hit i ON i.item=v.item
              JOIN weighed w ON w.answer=i.answer WHERE w.recent)`
          : sql`'[]'::jsonb`
      } AS ids`)
  return Result.parse(rows[0])
}

const Question = z.object({
  prompt: DocumentId,
  text: z.string().nullable(),
  answers: n,
  of: n,
  sources: z.array(Assistant),
  answer: DocumentId,
  last: time,
})
// The questions behind one page or website, most answers first.
export async function questions(tx: Tx, s: Scope, r: Reader, q: Selection, item: string) {
  const { rows } = await tx.execute(sql`WITH ${shared(s, r, q)}
    SELECT a.prompt,a.question AS text,count(i.answer) AS answers,count(*) AS of,
      array_agg(DISTINCT a.who) FILTER (WHERE i.answer IS NOT NULL) AS sources,
      (array_agg(a.answer ORDER BY a.measured_at DESC,a.answer) FILTER (WHERE i.answer IS NOT NULL))[1] AS answer,
      max(a.measured_at) FILTER (WHERE i.answer IS NOT NULL) AS last,count(*) OVER () AS total
    FROM a LEFT JOIN hit i ON i.answer=a.answer AND i.item=${item} WHERE a.recent
    GROUP BY a.prompt,a.question HAVING count(i.answer)>0
    ORDER BY 3 DESC,7 DESC,1 LIMIT ${citationQuestionLimit}`)
  return {
    total: z.object({ total: n }).optional().parse(rows[0])?.total ?? 0,
    rows: z.array(Question).parse(rows),
  }
}
// The newest full address behind a page.
export async function address(tx: Tx, s: Scope, answer: DocumentId, page: string) {
  const { rows } = await tx.execute(sql`SELECT c.url FROM data.visibility_citation c
    WHERE c.workspace_id=${s.site} AND c.answer=${answer} AND c.page=${page} ORDER BY c.place LIMIT 1`)
  return rows[0] ? z.object({ url: z.string() }).parse(rows[0]).url : null
}
