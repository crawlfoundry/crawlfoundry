import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { KeywordLocal } from '@crawlfoundry/contracts/keywords'
import { candidateState, localRow } from './keyword-local.ts'

export * from './discovery-sources.ts'
export * from './discovery-tasks.ts'
export * from './discovery-review.ts'

// Storage of keyword discovery. User calls run inside the caller's module
// transaction and RLS. Worker calls run without a user and only reach the
// workspace of the leased task (data.discovery_lease_site). Task changes of
// the worker go through the definer functions of keyword_discovery_dispatch.sql.

// The most candidates of one run. Paging, enrichment and export stay within it.
export const candidateLimit = 5000

const Run = z.object({
  id: z.uuid(),
  number: z.coerce.number().int(),
  seeds: z.array(z.string()),
  market: z.string(),
  language: z.enum(['de', 'en', 'fr', 'es']),
  groups: z.array(z.string()),
  sources: z.record(z.string(), z.unknown()),
  created_at: z.coerce.number(),
  updated_at: z.coerce.number(),
  enriched_at: z.coerce.number().nullable().optional(),
  candidates: z.coerce.number().int().optional(),
  measured: z.coerce.number().int().optional(),
  with_volume: z.coerce.number().int().optional(),
})
export type RunRow = z.infer<typeof Run>

export async function createRun(
  tx: Tx,
  s: Scope,
  input: { seeds: string[]; market: string; language: string; groups: string[]; sources: object },
  now: number,
) {
  // The module lock holds the workspace row, so numbers never race.
  const result = await tx.execute(sql`INSERT INTO data.discovery_run
    (workspace_id,organization_id,number,seeds,market,language,groups,sources,created_by,created_at,updated_at)
    VALUES(${s.site},${s.org},
      (SELECT coalesce(max(number),0)+1 FROM data.discovery_run WHERE workspace_id=${s.site}),
      ${JSON.stringify(input.seeds)}::jsonb,${input.market},${input.language},${sql.param(input.groups)}::text[],
      ${JSON.stringify(input.sources)}::jsonb,${s.actor},${now},${now})
    RETURNING id,number,seeds,market,language,groups,sources,created_at,updated_at,enriched_at`)
  return Run.parse(result.rows[0])
}

const runColumns = sql`r.id,r.number,r.seeds,r.market,r.language,r.groups,r.sources,r.created_at,r.updated_at,r.enriched_at,
  (SELECT count(*) FROM data.discovery_candidate c WHERE c.workspace_id=r.workspace_id AND c.run_id=r.id) AS candidates,
  (SELECT count(*) FROM data.discovery_candidate c CROSS JOIN LATERAL (SELECT 1 FROM data.discovery_metric m
    WHERE m.workspace_id=c.workspace_id AND m.market=r.market AND m.language=r.language AND m.key=c.key LIMIT 1) m
    WHERE c.workspace_id=r.workspace_id AND c.run_id=r.id) AS measured,
  (SELECT count(*) FROM data.discovery_candidate c CROSS JOIN LATERAL (SELECT 1 FROM data.discovery_metric m
    WHERE m.workspace_id=c.workspace_id AND m.market=r.market AND m.language=r.language AND m.key=c.key
      AND m.volume IS NOT NULL LIMIT 1) m
    WHERE c.workspace_id=r.workspace_id AND c.run_id=r.id) AS with_volume`
export async function runByNumber(tx: Tx, site: string, number: number) {
  const result = await tx.execute(
    sql`SELECT ${runColumns} FROM data.discovery_run r WHERE r.workspace_id=${site} AND r.number=${number}`,
  )
  return result.rows[0] ? Run.parse(result.rows[0]) : undefined
}
export async function runById(tx: Tx, site: string, id: string) {
  const result = await tx.execute(
    sql`SELECT ${runColumns} FROM data.discovery_run r WHERE r.workspace_id=${site} AND r.id=${id}`,
  )
  return result.rows[0] ? Run.parse(result.rows[0]) : undefined
}
const Listed = Run.extend({
  spent_cents: z.coerce.number().int(),
  purchases: z.array(z.string()),
  found: z.array(z.object({ source: z.string(), found: z.coerce.number().int() })),
})
// One page of runs, newest first, with spending, purchase kinds and
// candidates per source.
export async function listRuns(tx: Tx, site: string, page = 1, pageSize = 100) {
  const result = await tx.execute(
    sql`SELECT ${runColumns},
      (SELECT coalesce(sum(t.charged_cents),0) FROM data.discovery_task t
        WHERE t.workspace_id=r.workspace_id AND t.run_id=r.id AND t.kind<>'collect') AS spent_cents,
      ARRAY(SELECT DISTINCT t.kind FROM data.discovery_task t WHERE t.workspace_id=r.workspace_id
        AND t.run_id=r.id AND t.kind<>'collect' AND t.accepted_at IS NOT NULL ORDER BY t.kind) AS purchases,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('source',x.s,'found',x.n) ORDER BY x.n DESC,x.s),'[]'::jsonb)
        FROM (SELECT s,count(*) AS n FROM data.discovery_candidate c,unnest(c.sources) s
          WHERE c.workspace_id=r.workspace_id AND c.run_id=r.id GROUP BY s) x) AS found
    FROM data.discovery_run r WHERE r.workspace_id=${site}
    ORDER BY r.number DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
  )
  const total = await tx.execute(
    sql`SELECT count(*) AS n FROM data.discovery_run WHERE workspace_id=${site}`,
  )
  return {
    total: z.coerce
      .number()
      .int()
      .parse(total.rows[0]?.n ?? 0),
    runs: z.array(Listed).parse(result.rows),
  }
}
export async function updateRun(
  tx: Tx,
  site: string,
  id: string,
  change: { seeds?: string[]; sources?: Record<string, unknown> },
  now: number,
) {
  // Source states merge key by key, so the worker and a request never drop each other's state.
  await tx.execute(sql`UPDATE data.discovery_run SET
    seeds=${change.seeds ? sql`${JSON.stringify(change.seeds)}::jsonb` : sql`seeds`},
    sources=sources||${JSON.stringify(change.sources ?? {})}::jsonb,
    updated_at=greatest(updated_at,${now})
    WHERE workspace_id=${site} AND id=${id}`)
}
export async function deleteRun(tx: Tx, s: Scope, number: number) {
  const result = await tx.execute(sql`SELECT data.delete_discovery_run(${s.site},${number}) AS value`)
  return z.enum(['ok', 'not_found', 'busy']).parse(result.rows[0]?.value)
}

export type CandidateInput = {
  key: string
  phrase: string
  words: number
  question: string | null
  sources: string[]
  provenance: object[]
}
// Adds new rows and merges sources and provenance into existing ones.
export async function upsertCandidates(
  tx: Tx,
  site: string,
  run: string,
  rows: readonly CandidateInput[],
  now: number,
  limit: number,
) {
  let added = 0
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500)
    const result = await tx.execute(sql`WITH input AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
        AS x(key text,phrase text,words int,question text,sources text[],provenance jsonb)),
    room AS (SELECT greatest(0,${limit}-count(*)) AS n FROM data.discovery_candidate WHERE workspace_id=${site} AND run_id=${run}),
    fresh AS (SELECT i.* FROM input i WHERE NOT EXISTS(SELECT FROM data.discovery_candidate c
      WHERE c.workspace_id=${site} AND c.run_id=${run} AND c.key=i.key) ORDER BY i.key LIMIT (SELECT n FROM room)),
    merged AS (UPDATE data.discovery_candidate c SET
        sources=(SELECT array_agg(DISTINCT v ORDER BY v) FROM unnest(c.sources||i.sources) v),
        provenance=CASE WHEN jsonb_array_length(c.provenance)>=12 THEN c.provenance ELSE
          (SELECT coalesce(jsonb_agg(DISTINCT e),'[]'::jsonb) FROM (SELECT e FROM jsonb_array_elements(c.provenance||i.provenance) e LIMIT 12) l) END
      FROM input i WHERE c.workspace_id=${site} AND c.run_id=${run} AND c.key=i.key RETURNING c.key)
    INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,question,sources,provenance,created_at)
    SELECT ${run},${site},key,phrase,words,question,sources,provenance,${now} FROM fresh
    ON CONFLICT DO NOTHING RETURNING key`)
    added += result.rows.length
  }
  return added
}

const metricColumns = sql`m.volume,m.difficulty,m.competition,m.cpc_minor,m.cpc_currency,m.intent,m.trend,m.measured_at`
// A lookup by the full key for every candidate. A fresh run has no planner
// statistics yet, and a plain join then scans all metrics of the market per
// candidate. LIMIT 1 keeps the lookup from being flattened into that join.
const metricJoin = (run: RunRow) => sql`LEFT JOIN LATERAL (SELECT ${metricColumns}
  FROM data.discovery_metric m WHERE m.workspace_id=c.workspace_id AND m.market=${run.market}
  AND m.language=${run.language} AND m.key=c.key LIMIT 1) m ON true`
// The town of a query. The stored key is the form of a saved keyword, not the folded one.
const localJoin = (run: RunRow, { place }: CandidateFilter) =>
  place === undefined
    ? sql``
    : sql` LEFT JOIN LATERAL (SELECT v.* FROM data.local_volume v WHERE v.workspace_id=c.workspace_id
  AND v.market=${run.market} AND v.language=${run.language} AND v.place=${place}::integer
  AND v.key=data.volume_key(c.phrase) LIMIT 1) lv ON true`
const localColumns = ({ place }: CandidateFilter) =>
  place === undefined
    ? sql``
    : sql`,lv.volume AS lv_volume,lv.cpc_minor AS lv_cpc,${candidateState} AS lv_state,lv.measured_at AS lv_at`
// The opportunity score of keyword-discovery-text.ts in SQL, with the same
// floating point steps and Math.round (half up).
const opportunitySql = sql`CASE WHEN m.volume IS NULL THEN NULL ELSE floor(
    floor(least(1::float8,log(m.volume::float8+1)/5)*100+0.5)*0.5::float8
    +(CASE WHEN m.difficulty IS NULL THEN 50 ELSE 100-m.difficulty END)*0.35::float8
    +(CASE WHEN c.position IS NULL THEN 60 WHEN c.position<=3 THEN 20 WHEN c.position<=20 THEN 100 ELSE 60 END)*0.15::float8
    +0.5)::int END`

const CandidateRow = z.object({
  key: z.string(),
  phrase: z.string(),
  words: z.coerce.number().int(),
  question: z.string().nullable(),
  sources: z.array(z.string()),
  provenance: z.array(z.record(z.string(), z.unknown())),
  created_at: z.coerce.number(),
  saved: z.boolean(),
  position: z.coerce.number().nullable(),
  position_url: z.string().nullable(),
  position_source: z.enum(['search_console', 'ranking']).nullable(),
  topic: z.string().nullable(),
  volume: z.coerce.number().nullable(),
  difficulty: z.coerce.number().nullable(),
  competition: z.coerce.number().nullable(),
  cpc_minor: z.coerce.number().nullable(),
  cpc_currency: z.string().nullable(),
  intent: z.string().nullable(),
  trend: z.array(z.object({ month: z.string(), volume: z.number() })).nullable(),
  measured_at: z.coerce.number().nullable(),
  opportunity: z.coerce.number().int().nullable(),
  local: KeywordLocal.optional(),
})
export type CandidateRow = z.infer<typeof CandidateRow>
const candidateColumns = sql`c.key,c.phrase,c.words,c.question,c.sources,c.provenance,c.created_at,c.saved,
  c.position,c.position_url,c.position_source,c.topic,${metricColumns},${opportunitySql} AS opportunity`

type Range = { min?: number | undefined; max?: number | undefined } | undefined
export type CandidateFilter = {
  tab: 'all' | 'questions' | 'fanout' | 'new' | 'easy' | 'volume'
  sort: keyof typeof sorts
  desc: boolean
  volume?: Range
  difficulty?: Range
  cpc?: Range
  words?: Range
  intent?: string[] | undefined
  // Folded terms. A row matches when its key contains the term.
  include?: string[] | undefined
  exclude?: string[] | undefined
  sources?: string[] | undefined
  // A purchase: only candidates it delivered.
  order?: string | undefined
  onlyNew?: boolean | undefined
  onlyQuestions?: boolean | undefined
  // Question words such as "wie". A row matches one of them.
  questions?: string[] | undefined
  topic?: string | undefined
  topics?: string[] | undefined
  // Folded text the key begins with, or equals.
  starts?: string | undefined
  exact?: string | undefined
  place?: number | undefined
  onlyOpen?: boolean | undefined
}
function within(column: SQL, range: Range) {
  if (!range) return sql`true`
  return sql`(${column} IS NOT NULL${range.min === undefined ? sql`` : sql` AND ${column}>=${range.min}`}${
    range.max === undefined ? sql`` : sql` AND ${column}<=${range.max}`
  })`
}
function filters(q: CandidateFilter) {
  const parts: SQL[] = [
    within(sql`m.volume`, q.volume),
    within(sql`m.difficulty`, q.difficulty),
    within(sql`m.cpc_minor`, q.cpc),
    within(sql`c.words`, q.words),
  ]
  if (q.intent?.length) parts.push(sql`m.intent=ANY(${sql.param(q.intent)}::text[])`)
  for (const term of q.include ?? []) parts.push(sql`strpos(c.key,${term})>0`)
  for (const term of q.exclude ?? []) parts.push(sql`strpos(c.key,${term})=0`)
  if (q.sources?.length) parts.push(sql`c.sources&&${sql.param(q.sources)}::text[]`)
  if (q.order) parts.push(sql`c.provenance @> ${JSON.stringify([{ order: q.order }])}::jsonb`)
  if (q.onlyNew) parts.push(sql`NOT c.saved`)
  if (q.onlyQuestions) parts.push(sql`c.question IS NOT NULL`)
  if (q.questions?.length) parts.push(sql`c.question=ANY(${sql.param(q.questions)}::text[])`)
  if (q.topic) parts.push(sql`c.topic=${q.topic}`)
  if (q.topics?.length) parts.push(sql`c.topic=ANY(${sql.param(q.topics)}::text[])`)
  if (q.starts) parts.push(sql`starts_with(c.key,${q.starts})`)
  if (q.exact) parts.push(sql`c.key=${q.exact}`)
  if (q.place !== undefined && q.onlyOpen) parts.push(sql`lv.key IS NULL`)
  return sql.join(parts, sql` AND `)
}
const tabs = {
  all: sql`true`,
  questions: sql`f.question IS NOT NULL`,
  fanout: sql`f.sources&&ARRAY['fanout','fanout_stated']`,
  new: sql`NOT f.saved`,
  easy: sql`(f.difficulty IS NOT NULL AND f.difficulty<30)`,
  volume: sql`(f.volume IS NOT NULL AND f.volume>=100)`,
}
const sorts = {
  volume: sql`f.volume`,
  difficulty: sql`f.difficulty`,
  cpc: sql`f.cpc_minor`,
  phrase: sql`lower(f.phrase) COLLATE "C"`,
  words: sql`f.words`,
  opportunity: sql`f.opportunity`,
  position: sql`f.position`,
  created: sql`f.created_at`,
  local: sql`f.lv_volume`,
  localCpc: sql`f.lv_cpc`,
}
// Rows without a value always come last. Ties fall back to the key.
function order(q: CandidateFilter) {
  const column = sorts[q.sort]
  return sql`(${column}) IS NULL,${column} ${q.desc ? sql`DESC` : sql`ASC`},f.key COLLATE "C"`
}
function filtered(site: string, run: RunRow, q: CandidateFilter) {
  return sql`SELECT ${candidateColumns}${localColumns(q)}${localRow(q, candidateState)}
    FROM data.discovery_candidate c ${metricJoin(run)}${localJoin(run, q)}
    WHERE c.workspace_id=${site} AND c.run_id=${run.id} AND ${filters(q)}`
}

const Facets = z.object({
  total: z.coerce.number().int(),
  rows: z.array(CandidateRow),
  tabs: z.object({
    all: z.coerce.number().int(),
    questions: z.coerce.number().int(),
    fanout: z.coerce.number().int(),
    new: z.coerce.number().int(),
    easy: z.coerce.number().int(),
    volume: z.coerce.number().int(),
  }),
  sources: z.record(z.string(), z.coerce.number().int()),
  intents: z.record(z.string(), z.coerce.number().int()),
  orders: z.array(z.object({ id: z.string(), count: z.coerce.number().int() })),
  terms: z.array(z.object({ term: z.string(), count: z.coerce.number().int() })),
  questions: z.array(z.object({ word: z.string(), count: z.coerce.number().int() })),
  local: z.object({ open: z.int(), since: z.int().nullable() }).nullable(),
})
// One page of a run with its tab, source, intent, term and question counts. Filters,
// sorting and paging run in SQL over at most 5,000 rows of the run.
export async function candidatePage(
  tx: Tx,
  site: string,
  run: RunRow,
  q: CandidateFilter & { page: number; pageSize: number },
) {
  const offset = (q.page - 1) * q.pageSize
  // f holds only the narrow columns that filters, sorts and facets need. The
  // full rows are read for the keys of the page alone.
  const result = await tx.execute(sql`WITH f AS MATERIALIZED (SELECT c.key,c.phrase,c.words,c.question,
      c.sources,c.saved,c.terms,c.created_at,c.position,m.volume,m.difficulty,m.cpc_minor,m.intent,
      ${opportunitySql} AS opportunity,
      ARRAY(SELECT DISTINCT e->>'order' FROM jsonb_array_elements(c.provenance) e WHERE e ? 'order') AS orders${localColumns(q)}
      FROM data.discovery_candidate c ${metricJoin(run)}${localJoin(run, q)}
      WHERE c.workspace_id=${site} AND c.run_id=${run.id} AND ${filters(q)}),
    p AS (SELECT f.key,row_number() OVER (ORDER BY ${order(q)}) AS ord FROM f WHERE ${tabs[q.tab]}
      ORDER BY ord LIMIT ${q.pageSize} OFFSET ${offset})
    SELECT (SELECT count(*) FROM f WHERE ${tabs[q.tab]}) AS total,
      (SELECT coalesce(jsonb_agg(to_jsonb(r)-'ord' ORDER BY r.ord),'[]'::jsonb) FROM
        (SELECT ${candidateColumns}${localRow(q, candidateState)},p.ord FROM p CROSS JOIN LATERAL (SELECT * FROM data.discovery_candidate c
          WHERE c.run_id=${run.id} AND c.key=p.key AND c.workspace_id=${site} LIMIT 1) c ${metricJoin(run)}${localJoin(run, q)}) r) AS rows,
      ${
        q.place === undefined
          ? sql`NULL::jsonb`
          : sql`(SELECT jsonb_build_object('open',count(*) FILTER (WHERE f.lv_state='open'),'since',min(f.lv_at))
        FROM f WHERE ${tabs[q.tab]})`
      } AS local,
      (SELECT jsonb_build_object('all',count(*),'questions',count(*) FILTER (WHERE ${tabs.questions}),
        'fanout',count(*) FILTER (WHERE ${tabs.fanout}),'new',count(*) FILTER (WHERE ${tabs.new}),
        'easy',count(*) FILTER (WHERE ${tabs.easy}),'volume',count(*) FILTER (WHERE ${tabs.volume})) FROM f) AS tabs,
      (SELECT coalesce(jsonb_object_agg(x.source,x.n),'{}'::jsonb) FROM
        (SELECT s AS source,count(*) AS n FROM f,unnest(f.sources) s GROUP BY s) x) AS sources,
      (SELECT coalesce(jsonb_object_agg(x.intent,x.n),'{}'::jsonb) FROM
        (SELECT f.intent,count(*) AS n FROM f WHERE f.intent IS NOT NULL GROUP BY f.intent) x) AS intents,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'count',x.n)),'[]'::jsonb) FROM
        (SELECT o AS id,count(*) AS n FROM f,unnest(f.orders) o GROUP BY o LIMIT 100) x) AS orders,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('term',x.term,'count',x.n) ORDER BY x.n DESC,x.term COLLATE "C"),'[]'::jsonb)
        FROM (SELECT term,count(*) AS n FROM f,unnest(f.terms) term
          GROUP BY term HAVING count(*)>=2 ORDER BY count(*) DESC,term COLLATE "C" LIMIT 30) x) AS terms,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('word',x.question,'count',x.n) ORDER BY x.n DESC,x.question COLLATE "C"),'[]'::jsonb)
        FROM (SELECT question,count(*) AS n FROM f WHERE question IS NOT NULL
          GROUP BY question ORDER BY count(*) DESC,question COLLATE "C" LIMIT 40) x) AS questions`)
  return Facets.parse(result.rows[0])
}
// Every filtered row of a run in the chosen order, for the export.
export async function candidateList(tx: Tx, site: string, run: RunRow, q: CandidateFilter) {
  const result = await tx.execute(sql`WITH f AS (${filtered(site, run, q)})
    SELECT * FROM f WHERE ${tabs[q.tab]} ORDER BY ${order(q)} LIMIT ${candidateLimit}`)
  return z.array(CandidateRow).parse(result.rows)
}
// Selected rows of a run, by key.
export async function candidatesByKey(tx: Tx, site: string, run: RunRow, keys: readonly string[]) {
  if (!keys.length) return []
  const result =
    await tx.execute(sql`SELECT ${candidateColumns} FROM data.discovery_candidate c ${metricJoin(run)}
    WHERE c.workspace_id=${site} AND c.run_id=${run.id} AND c.key=ANY(${sql.param([...keys])}::text[])
    ORDER BY c.key LIMIT ${candidateLimit}`)
  return z.array(CandidateRow).parse(result.rows)
}
// Candidates related to one candidate: found by expanding it (seed), the seed
// it was found from (origin) and members of its topic. Expansions come first.
const RelatedRow = z.object({
  key: z.string(),
  phrase: z.string(),
  question: z.string().nullable(),
  volume: z.coerce.number().nullable(),
  opportunity: z.coerce.number().int().nullable(),
  via: z.enum(['seed', 'origin', 'topic']),
})
export async function relatedCandidates(
  tx: Tx,
  site: string,
  run: RunRow,
  row: { key: string; phrase: string; topic: string | null; provenance: Record<string, unknown>[] },
) {
  const seeds = [...new Set(row.provenance.flatMap((p) => (typeof p.seed === 'string' ? [p.seed] : [])))]
  const result = await tx.execute(sql`SELECT * FROM (SELECT c.key,c.phrase,c.question,m.volume,
      ${opportunitySql} AS opportunity,
      CASE WHEN c.provenance @> ${JSON.stringify([{ seed: row.phrase }])}::jsonb THEN 'seed'
        WHEN lower(c.phrase)=ANY(${sql.param(seeds.map((x) => x.toLowerCase()))}::text[]) THEN 'origin'
        ELSE 'topic' END AS via
    FROM data.discovery_candidate c ${metricJoin(run)}
    WHERE c.workspace_id=${site} AND c.run_id=${run.id} AND c.key<>${row.key}
      AND (c.provenance @> ${JSON.stringify([{ seed: row.phrase }])}::jsonb
        OR lower(c.phrase)=ANY(${sql.param(seeds.map((x) => x.toLowerCase()))}::text[])
        OR (${row.topic}::text IS NOT NULL AND c.topic=${row.topic}))) x
    ORDER BY CASE x.via WHEN 'seed' THEN 0 WHEN 'origin' THEN 1 ELSE 2 END,
      x.volume IS NULL,x.volume DESC,x.key COLLATE "C" LIMIT 60`)
  return z.array(RelatedRow).parse(result.rows)
}
// Stored rankings of the saved keyword with this phrase in the run's market,
// newest first. Search Console has no stored series per query here.
export async function positionHistory(tx: Tx, site: string, run: RunRow, normalized: string) {
  const result = await tx.execute(sql`SELECT p.observed_at,p.position
    FROM data.keyword k CROSS JOIN LATERAL data.keyword_positions(${site},ARRAY[k.id],NULL,NULL,30) p
    WHERE k.workspace_id=${site} AND k.normalized=${normalized} AND k.market=${run.market}
      AND k.language=${run.language} AND k.location='' AND p.position IS NOT NULL
    ORDER BY p.observed_at DESC LIMIT 30`)
  return z
    .array(z.object({ observed_at: z.coerce.number(), position: z.coerce.number() }))
    .parse(result.rows)
}
// Keys and phrases of a run, oldest first, for quotes and the enrichment.
const Basic = z.object({ key: z.string(), phrase: z.string() })
export async function candidateKeys(tx: Tx, site: string, run: string) {
  const result = await tx.execute(sql`SELECT key,phrase FROM data.discovery_candidate
    WHERE workspace_id=${site} AND run_id=${run} ORDER BY key LIMIT ${candidateLimit}`)
  return z.array(Basic).parse(result.rows)
}

// Stores the enrichment computed at one moment. False when a newer one exists.
export async function storeEnrichment(
  tx: Tx,
  site: string,
  run: string,
  stamp: number,
  items: readonly {
    key: string
    saved: boolean
    position: number | null
    url: string | null
    origin: 'search_console' | 'ranking' | null
    topic: string | null
    terms: string[]
  }[],
  topics: readonly { id: string; rank: number; name: string }[],
) {
  const result = await tx.execute(sql`SELECT data.store_discovery_enrichment(${site},${run},${stamp},
    ${JSON.stringify(items)}::jsonb,${JSON.stringify(topics)}::jsonb) AS stored`)
  return result.rows[0]?.stored === true
}
const TopicRow = z.object({
  id: z.string(),
  name: z.string(),
  members: z.coerce.number().int(),
  volume: z.coerce.number().nullable(),
  measured: z.coerce.number().int(),
  difficulty: z.coerce.number().int().nullable(),
  best: z.coerce.number().nullable(),
  examples: z.array(z.string()),
})
// Topics of a run with their current metrics, in the stored order.
export async function topics(tx: Tx, site: string, run: RunRow) {
  const result = await tx.execute(sql`SELECT t.id,t.name,count(c.key) AS members,sum(m.volume) AS volume,
      count(m.volume) AS measured,round(avg(m.difficulty)) AS difficulty,min(c.position) AS best,
      (SELECT coalesce(jsonb_agg(e.phrase ORDER BY e.v DESC,e.key COLLATE "C"),'[]'::jsonb) FROM
        (SELECT c2.phrase,c2.key,coalesce(m2.volume,-1) AS v FROM data.discovery_candidate c2
          LEFT JOIN LATERAL (SELECT m2.volume FROM data.discovery_metric m2 WHERE m2.workspace_id=c2.workspace_id
            AND m2.market=${run.market} AND m2.language=${run.language} AND m2.key=c2.key LIMIT 1) m2 ON true
          WHERE c2.workspace_id=${site} AND c2.run_id=${run.id} AND c2.topic=t.id
          ORDER BY v DESC,c2.key COLLATE "C" LIMIT 5) e) AS examples
    FROM data.discovery_topic t
    JOIN data.discovery_candidate c ON c.workspace_id=t.workspace_id AND c.run_id=t.run_id AND c.topic=t.id
    ${metricJoin(run)}
    WHERE t.workspace_id=${site} AND t.run_id=${run.id}
    GROUP BY t.id,t.name,t.rank ORDER BY t.rank LIMIT 500`)
  const unassigned = await tx.execute(sql`SELECT count(*) AS n FROM data.discovery_candidate
    WHERE workspace_id=${site} AND run_id=${run.id} AND topic IS NULL`)
  return {
    topics: z.array(TopicRow).parse(result.rows),
    unassigned: z.coerce
      .number()
      .int()
      .parse(unassigned.rows[0]?.n ?? 0),
  }
}

export type MetricInput = {
  key: string
  phrase: string
  volume: number | null
  difficulty: number | null
  competition: number | null
  cpc: { minor: number; currency: string } | null
  intent: string | null
  trend: { month: string; volume: number }[]
  measuredAt: number
}
export async function upsertMetrics(
  tx: Tx,
  site: string,
  market: string,
  language: string,
  rows: readonly MetricInput[],
) {
  // Suppliers list spellings such as "seo-tool" and "seo tool" as separate
  // rows with one key. One statement may write a key only once. The newest
  // reading counts, of one delivery the spelling people search most. Volumes
  // of spellings are never added up.
  const unique = new Map<string, MetricInput>()
  for (const row of rows) {
    const known = unique.get(row.key)
    if (
      !known ||
      row.measuredAt > known.measuredAt ||
      (row.measuredAt === known.measuredAt && (row.volume ?? -1) > (known.volume ?? -1))
    )
      unique.set(row.key, row)
  }
  const list = [...unique.values()]
  for (let i = 0; i < list.length; i += 500) {
    const batch = list.slice(i, i + 500).map((r) => ({
      ...r,
      cpc_minor: r.cpc?.minor ?? null,
      cpc_currency: r.cpc?.currency ?? null,
    }))
    await tx.execute(sql`INSERT INTO data.discovery_metric
      (workspace_id,market,language,key,phrase,volume,difficulty,competition,cpc_minor,cpc_currency,intent,trend,measured_at)
      SELECT ${site},${market},${language},key,phrase,volume,difficulty,competition,cpc_minor,cpc_currency,intent,
        coalesce(trend,'[]'::jsonb),"measuredAt"
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(key text,phrase text,volume bigint,
        difficulty smallint,competition smallint,cpc_minor int,cpc_currency text,intent text,trend jsonb,"measuredAt" bigint)
      ON CONFLICT (workspace_id,market,language,key) DO UPDATE SET phrase=excluded.phrase,volume=excluded.volume,
        difficulty=excluded.difficulty,competition=excluded.competition,cpc_minor=excluded.cpc_minor,
        cpc_currency=excluded.cpc_currency,intent=excluded.intent,trend=excluded.trend,measured_at=excluded.measured_at
      WHERE (data.discovery_metric.measured_at,coalesce(data.discovery_metric.volume,-1))
        <=(excluded.measured_at,coalesce(excluded.volume,-1))`)
  }
}
export async function measuredSince(
  tx: Tx,
  site: string,
  market: string,
  language: string,
  keys: readonly string[],
  since: number,
) {
  if (!keys.length) return new Set<string>()
  const result = await tx.execute(sql`SELECT key FROM data.discovery_metric WHERE workspace_id=${site}
    AND market=${market} AND language=${language} AND measured_at>=${since} AND key=ANY(${sql.param([...keys])}::text[])`)
  return new Set(
    z
      .array(z.object({ key: z.string() }))
      .parse(result.rows)
      .map((r) => r.key),
  )
}
// Search volumes of folded phrases in the market of a run.
export async function volumes(tx: Tx, site: string, run: RunRow, keys: readonly string[]) {
  if (!keys.length) return new Map<string, number | null>()
  const result =
    await tx.execute(sql`SELECT key,volume FROM data.discovery_metric WHERE workspace_id=${site}
    AND market=${run.market} AND language=${run.language} AND key=ANY(${sql.param([...keys])}::text[])`)
  const rows = z
    .array(z.object({ key: z.string(), volume: z.coerce.number().nullable() }))
    .parse(result.rows)
  return new Map(rows.map((r) => [r.key, r.volume]))
}
