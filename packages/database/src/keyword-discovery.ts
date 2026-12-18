import { sql, type SQL } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import { z } from 'zod'
import { sqlState, type Database, type Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { discoveryQueue } from './queue.ts'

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
})
export type CandidateRow = z.infer<typeof CandidateRow>
const candidateColumns = sql`c.key,c.phrase,c.words,c.question,c.sources,c.provenance,c.created_at,c.saved,
  c.position,c.position_url,c.position_source,c.topic,${metricColumns},${opportunitySql} AS opportunity`

type Range = { min?: number | undefined; max?: number | undefined } | undefined
export type CandidateFilter = {
  tab: 'all' | 'questions' | 'fanout' | 'new' | 'easy' | 'volume'
  sort: 'volume' | 'difficulty' | 'cpc' | 'phrase' | 'words' | 'opportunity' | 'position' | 'created'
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
}
// Rows without a value always come last. Ties fall back to the key.
function order(q: CandidateFilter) {
  const column = sorts[q.sort]
  return sql`(${column}) IS NULL,${column} ${q.desc ? sql`DESC` : sql`ASC`},f.key COLLATE "C"`
}
function filtered(site: string, run: RunRow, q: CandidateFilter) {
  return sql`SELECT ${candidateColumns} FROM data.discovery_candidate c ${metricJoin(run)}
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
      ARRAY(SELECT DISTINCT e->>'order' FROM jsonb_array_elements(c.provenance) e WHERE e ? 'order') AS orders
      FROM data.discovery_candidate c ${metricJoin(run)}
      WHERE c.workspace_id=${site} AND c.run_id=${run.id} AND ${filters(q)}),
    p AS (SELECT f.key,row_number() OVER (ORDER BY ${order(q)}) AS ord FROM f WHERE ${tabs[q.tab]}
      ORDER BY ord LIMIT ${q.pageSize} OFFSET ${offset})
    SELECT (SELECT count(*) FROM f WHERE ${tabs[q.tab]}) AS total,
      (SELECT coalesce(jsonb_agg(to_jsonb(r)-'ord' ORDER BY r.ord),'[]'::jsonb) FROM
        (SELECT ${candidateColumns},p.ord FROM p CROSS JOIN LATERAL (SELECT * FROM data.discovery_candidate c
          WHERE c.run_id=${run.id} AND c.key=p.key AND c.workspace_id=${site} LIMIT 1) c ${metricJoin(run)}) r) AS rows,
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
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500).map((r) => ({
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
      WHERE data.discovery_metric.measured_at<=excluded.measured_at`)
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

// Saved keywords of the market with their latest metrics reading, if any.
const Saved = z.object({
  id: z.uuid(),
  phrase: z.string(),
  metrics: z.unknown().nullable(),
  observed_at: z.coerce.number().nullable(),
})
export async function savedKeywords(tx: Tx, site: string, market: string, language: string) {
  const result = await tx.execute(sql`SELECT k.id,k.phrase,r.value AS metrics,r.observed_at
    FROM data.keyword k LEFT JOIN LATERAL (SELECT value,observed_at FROM data.keyword_reading x
      WHERE x.workspace_id=k.workspace_id AND x.keyword_id=k.id AND x.kind='metrics'
      ORDER BY x.observed_at DESC LIMIT 1) r ON true
    WHERE k.workspace_id=${site} AND k.market=${market} AND k.language=${language} AND k.location=''
    ORDER BY k.created_at LIMIT 20000`)
  return z.array(Saved).parse(result.rows)
}
// "People also ask" and related searches of the newest stored result page of
// each keyword. Older pages carry neither and yield nothing.
export async function serpPhrases(tx: Tx, site: string, ids: readonly string[]) {
  if (!ids.length) return []
  const result = await tx.execute(sql`SELECT DISTINCT ON (keyword_id) keyword_id,
      COALESCE(value->'questions','[]'::jsonb) AS questions,COALESCE(value->'related','[]'::jsonb) AS related
    FROM data.keyword_reading WHERE workspace_id=${site} AND kind='serp'
      AND keyword_id=ANY(${sql.param([...ids])}::uuid[])
    ORDER BY keyword_id,observed_at DESC`)
  return z
    .array(
      z.object({
        keyword_id: z.string(),
        questions: z.array(z.string()).catch([]),
        related: z.array(z.string()).catch([]),
      }),
    )
    .parse(result.rows)
}
export async function savedPositions(tx: Tx, site: string, ids: readonly string[]) {
  if (!ids.length) return []
  const result = await tx.execute(sql`SELECT DISTINCT ON (keyword_id) keyword_id,position,landing
    FROM data.keyword_positions(${site},${sql.param([...ids])}::uuid[],NULL,NULL,NULL)
    WHERE position IS NOT NULL ORDER BY keyword_id,observed_at DESC`)
  return z
    .array(
      z.object({ keyword_id: z.uuid(), position: z.coerce.number(), landing: z.string().nullable() }),
    )
    .parse(result.rows)
}
export async function auditTitles(tx: Tx, site: string) {
  const result = await tx.execute(sql`SELECT data.discovery_audit_titles(${site}) AS value`)
  return z.array(z.string()).parse(result.rows[0]?.value ?? [])
}

export const TaskRow = z.object({
  id: z.uuid(),
  run_id: z.uuid(),
  kind: z.enum(['collect', 'metrics', 'related', 'competitor', 'fanout']),
  state: z.enum([
    'quoted',
    'queued',
    'running',
    'completed',
    'partial',
    'failed',
    'unresolved',
    'expired',
  ]),
  plan: z.record(z.string(), z.unknown()),
  progress: z.record(z.string(), z.unknown()),
  maximum_cents: z.coerce.number().int(),
  charged_cents: z.coerce.number().int().nullable(),
  held_cents: z.coerce.number().int(),
  held_until: z.coerce.number().nullable(),
  found: z.coerce.number().int(),
  created_at: z.coerce.number(),
  expires_at: z.coerce.number().nullable(),
  accepted_at: z.coerce.number().nullable(),
  finished_at: z.coerce.number().nullable(),
  issue: z.enum(['unavailable', 'provider', 'limit', 'not_exposed']).nullable(),
})
export type TaskRow = z.infer<typeof TaskRow>
const taskColumns = sql`id,run_id,kind,state,plan,progress,maximum_cents,charged_cents,held_cents,held_until,found,
  created_at,expires_at,accepted_at,finished_at,issue`
export async function insertTask(
  tx: Tx,
  s: Scope,
  task: {
    id: string
    run: string
    kind: TaskRow['kind']
    plan: object
    maximumCents: number
    expiresAt: number | null
  },
  now: number,
) {
  await tx.execute(sql`INSERT INTO data.discovery_task
    (id,workspace_id,organization_id,customer_id,run_id,kind,state,plan,maximum_cents,actor,created_at,expires_at)
    VALUES(${task.id},${s.site},${s.org},${s.customer},${task.run},${task.kind},
      ${task.kind === 'collect' ? 'queued' : 'quoted'},${JSON.stringify(task.plan)}::jsonb,${task.maximumCents},
      ${s.actor},${now},${task.expiresAt})`)
}
export async function tasks(tx: Tx, site: string, run: string) {
  const result = await tx.execute(sql`SELECT ${taskColumns} FROM data.discovery_task
    WHERE workspace_id=${site} AND run_id=${run} ORDER BY created_at DESC LIMIT 100`)
  return z.array(TaskRow).parse(result.rows)
}
export async function task(tx: Tx, site: string, id: string) {
  const result = await tx.execute(
    sql`SELECT ${taskColumns} FROM data.discovery_task WHERE workspace_id=${site} AND id=${id}`,
  )
  return result.rows[0] ? TaskRow.parse(result.rows[0]) : undefined
}
export async function busy(tx: Tx, site: string, run: string) {
  const result = await tx.execute(sql`SELECT EXISTS(SELECT FROM data.discovery_task
    WHERE workspace_id=${site} AND run_id=${run} AND state IN ('queued','running')) AS busy`)
  return result.rows[0]?.busy === true
}
// The runs among ids with queued or running work.
export async function busyRuns(tx: Tx, site: string, runs: readonly string[]) {
  const result = await tx.execute(sql`SELECT DISTINCT run_id FROM data.discovery_task
    WHERE workspace_id=${site} AND run_id=ANY(${sql.param([...runs])}::uuid[]) AND state IN ('queued','running')`)
  return z
    .array(z.object({ run_id: z.string() }))
    .parse(result.rows)
    .map((r) => r.run_id)
}
export async function admit(
  tx: Tx,
  s: Scope,
  id: string,
  idem: string,
  maximumCents: number,
  priceVersion: number,
) {
  const result = await tx.execute(
    sql`SELECT data.admit_discovery(${s.site},${id},${idem},${maximumCents},${priceVersion}) AS value`,
  )
  return z
    .enum(['ok', 'replay', 'conflict', 'expired', 'limit', 'channel', 'not_found'])
    .parse(result.rows[0]?.value)
}
// Registered money limits of the person in this workspace with their use.
export async function limits(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT data.discovery_limits(${s.site}) AS value`)
  return z
    .array(
      z.object({
        scope: z.enum(['installation', 'person', 'organization', 'customer', 'workspace', 'host']),
        period: z.enum(['daily', 'monthly', 'lifetime']),
        maximumCents: z.coerce.number().int(),
        usedCents: z.coerce.number().int(),
        canRaise: z.boolean().default(false),
        resetsAt: z.coerce.number().nullable().default(null),
      }),
    )
    .parse(result.rows[0]?.value ?? [])
}
export async function takeUsage(tx: Tx, s: Scope, perMinute: number, purpose: 'live' | 'quote') {
  const result = await tx.execute(
    sql`SELECT data.take_discovery_usage(${s.site},${perMinute},${purpose}) AS value`,
  )
  return result.rows[0]?.value === true
}
// Installation-wide pace of Google suggestions: the wait in milliseconds, or
// null when it would exceed the patience.
export async function takeSlot(tx: Tx, gap: number, patience: number) {
  const result = await tx.execute(sql`SELECT app.take_autocomplete_slot(${gap},${patience}) AS wait`)
  const wait = z.coerce.number().int().parse(result.rows[0]?.wait)
  return wait < 0 ? null : wait
}

const Cell = z.object({
  order_id: z.uuid(),
  prompt: z.string(),
  seed: z.string(),
  provider: z.string(),
  model: z.string(),
  state: z.enum(['ok', 'stated', 'no_search', 'not_exposed', 'failed']),
  queries: z.array(z.string()),
})
export async function fanoutCells(tx: Tx, site: string, run: string) {
  const result = await tx.execute(sql`SELECT order_id,prompt,seed,provider,model,state,queries
    FROM data.discovery_fanout WHERE workspace_id=${site} AND run_id=${run} ORDER BY created_at,prompt,provider,model LIMIT 4000`)
  return z.array(Cell).parse(result.rows)
}

// Installation-wide autocomplete cache, keyed by a hash only.
export async function cached(tx: Tx, key: string, since: number) {
  const result = await tx.execute(
    sql`SELECT suggestions FROM app.autocomplete_cache WHERE key=${key} AND fetched_at>=${since}`,
  )
  const value = result.rows[0]?.suggestions
  return value === undefined ? undefined : z.array(z.string()).parse(value)
}
export async function cache(tx: Tx, key: string, suggestions: readonly string[], now: number) {
  await tx.execute(sql`INSERT INTO app.autocomplete_cache(key,suggestions,fetched_at)
    VALUES(${key},${JSON.stringify(suggestions.slice(0, 100))}::jsonb,${now})
    ON CONFLICT (key) DO UPDATE SET suggestions=excluded.suggestions,fetched_at=excluded.fetched_at`)
}
export async function pruneCache(tx: Tx, before: number) {
  await tx.execute(sql`DELETE FROM app.autocomplete_cache WHERE key IN (SELECT key FROM app.autocomplete_cache
    WHERE fetched_at<${before} ORDER BY fetched_at LIMIT 1000)`)
}

// Worker side. A lease binds the transaction to one task and its workspace.
const Send = z.object({
  step: z.int(),
  part: z.int(),
  state: z.enum(['sent', 'answered']),
})
export const Claimed = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  organizationId: z.uuid(),
  customerId: z.uuid(),
  runId: z.uuid(),
  kind: TaskRow.shape.kind,
  plan: z.record(z.string(), z.unknown()),
  progress: z.record(z.string(), z.unknown()),
  attempts: z.int(),
  generation: z.int(),
  maximumCents: z.int(),
  found: z.int(),
  sends: z.array(Send),
})
export type Claimed = z.infer<typeof Claimed>
export async function claim(tx: Tx, lease: string, wanted: string | null) {
  const result = await tx.execute(
    sql`SELECT data.claim_discovery_task(${lease},${wanted}::uuid) AS value`,
  )
  const value = result.rows[0]?.value
  if (value == null) return null
  const skipped = z.object({ skipped: z.uuid() }).safeParse(value)
  return skipped.success ? ('skipped' as const) : Claimed.parse(value)
}
export async function bindLease(tx: Tx, id: string, lease: string) {
  await tx.execute(
    sql`SELECT set_config('cf.discovery_task',${id},true),set_config('cf.discovery_lease',${lease},true)`,
  )
  const result = await tx.execute(sql`SELECT data.discovery_lease_site() AS site`)
  return typeof result.rows[0]?.site === 'string'
}
export async function beat(tx: Tx, id: string, lease: string, progress: object, found: number) {
  const result = await tx.execute(
    sql`SELECT data.discovery_beat(${id},${lease},${JSON.stringify(progress)}::jsonb,${found}) AS ok`,
  )
  return result.rows[0]?.ok === true
}
// Durable intent of one paid request, committed before it leaves.
export async function intent(
  tx: Tx,
  id: string,
  lease: string,
  step: number,
  part: number,
  maximumEur: string,
) {
  const result = await tx.execute(
    sql`SELECT data.discovery_intent(${id},${lease},${step},${part},${maximumEur}::numeric) AS value`,
  )
  return z.enum(['ok', 'sent', 'lost', 'revoked']).parse(result.rows[0]?.value)
}
export async function answer(
  tx: Tx,
  id: string,
  lease: string,
  step: number,
  part: number,
  costEur: string,
) {
  const result = await tx.execute(
    sql`SELECT data.discovery_answer(${id},${lease},${step},${part},${costEur}::numeric) AS ok`,
  )
  return result.rows[0]?.ok === true
}
const Closed = z.object({
  state: z.enum(['completed', 'partial', 'failed', 'unresolved']),
  chargedCents: z.int().nullable(),
  heldCents: z.int(),
})
export async function finish(
  tx: Tx,
  id: string,
  lease: string,
  outcome: {
    state: 'completed' | 'partial' | 'failed'
    found: number
    issue: TaskRow['issue']
    progress: object
  },
) {
  const result = await tx.execute(sql`SELECT data.finish_discovery(${id},${lease},${outcome.state},
    ${outcome.found},${outcome.issue},${JSON.stringify(outcome.progress)}::jsonb) AS value`)
  const value = result.rows[0]?.value
  return value == null ? null : Closed.parse(value)
}
export async function sweep(tx: Tx) {
  const result = await tx.execute(sql`SELECT data.sweep_discovery() AS value`)
  return z.object({ expired: z.int(), removed: z.int(), released: z.int() }).parse(result.rows[0]?.value)
}
export async function insertFanout(
  tx: Tx,
  site: string,
  run: string,
  order: string,
  cell: {
    prompt: string
    seed: string
    provider: string
    model: string
    state: string
    queries: string[]
    language: string
  },
  now: number,
) {
  await tx.execute(sql`INSERT INTO data.discovery_fanout
    (order_id,run_id,workspace_id,prompt,seed,provider,model,state,queries,language,created_at)
    VALUES(${order},${run},${site},${cell.prompt},${cell.seed},${cell.provider},${cell.model},${cell.state},
      ${JSON.stringify(cell.queries)}::jsonb,${cell.language},${now}) ON CONFLICT DO NOTHING`)
}

// Search Console queries of the workspace. Null when that module is off for
// the person. The call runs in a savepoint: the refusal must not end the
// surrounding transaction. Any other failure propagates.
const SearchQuery = z.object({
  name: z.string(),
  clicks: z.coerce.number().catch(0),
  impressions: z.coerce.number().catch(0),
  position: z.coerce.number().nullable().catch(null),
  page: z.string().nullable().catch(null),
})
export type SearchQuery = z.infer<typeof SearchQuery>
const Snapshot = z.object({
  current: z.object({ period: z.object({ from: z.string(), to: z.string() }) }).optional(),
  groups: z.object({ query: z.array(z.unknown()).optional() }).optional(),
  queryPages: z.array(z.unknown()).optional(),
})
// Search Console queries of the website: the stored query rows of the newest
// row set, else the queries of the stored connection snapshot (the report the
// Search Console page shows). Each query carries its best page by clicks, then
// impressions. null: the module is off or the person has no access.
export async function searchQueries(tx: Tx, site: string) {
  try {
    return await tx.transaction(async (sp) => {
      const stored = await sp.execute(sql`SELECT data.list_search_rows(${site},NULL,NULL,NULL,'query',
        NULL,'all','all',NULL,NULL,'impressions','desc',1,1000) AS value`)
      const rows = z
        .object({ items: z.array(z.unknown()), period: z.unknown().optional() })
        .nullable()
        .safeParse(stored.rows[0]?.value ?? null)
      const items = rows.success ? (rows.data?.items ?? []) : []
      if (items.length)
        return {
          fetchedAt: null,
          period: null,
          rows: items.flatMap((x) => SearchQuery.safeParse(x).data ?? []),
        }
      const status = await sp.execute(
        sql`SELECT s->'snapshot' AS snapshot,(s->>'fetchedAt')::bigint AS fetched_at
          FROM (SELECT data.source_status(${site},'googleSearch') AS s) x WHERE s->>'provider'='gsc'`,
      )
      const snap = Snapshot.safeParse(status.rows[0]?.snapshot ?? null)
      if (!snap.success) return { fetchedAt: null, period: null, rows: [] }
      const pages = new Map<string, { page: string; clicks: number; impressions: number }>()
      for (const raw of snap.data.queryPages ?? []) {
        const row = z
          .object({ name: z.string(), page: z.string(), clicks: z.number(), impressions: z.number() })
          .safeParse(raw).data
        if (!row) continue
        const best = pages.get(row.name)
        if (
          !best ||
          row.clicks > best.clicks ||
          (row.clicks === best.clicks && row.impressions > best.impressions)
        )
          pages.set(row.name, row)
      }
      return {
        fetchedAt: z.coerce
          .number()
          .nullable()
          .catch(null)
          .parse(status.rows[0]?.fetched_at ?? null),
        period: snap.data.current?.period ?? null,
        rows: (snap.data.groups?.query ?? []).flatMap((raw) => {
          const row = SearchQuery.omit({ page: true }).safeParse(raw).data
          return row ? [{ ...row, page: pages.get(row.name)?.page ?? null }] : []
        }),
      }
    })
  } catch (error) {
    if (sqlState(error) === '42501') return null
    throw error
  }
}
const Rival = z.object({
  domain: z.string(),
  label: z.string().nullable(),
  origins: z.array(z.string()),
  keywords: z.coerce.number().int(),
  shared: z.coerce.number().int(),
  best: z.coerce.number().int().nullable(),
  analyzed: z.string().nullable(),
})
// Competitor domains the website already knows, free of charge: named in the
// Brain, fixed for rankings, found in the newest stored result list of each
// saved keyword (top 20, last 60 days) or analyzed in a stored domain
// analysis. RLS of each table decides what the reader sees. Hosts compare
// without "www.". Platforms (social networks, video and image sites,
// marketplaces, encyclopedias) are no competitors and stay out.
export async function competitorSuggestions(
  tx: Tx,
  site: string,
  own: string,
  platforms: readonly string[],
  limit: number,
) {
  const result = await tx.execute(sql`WITH latest AS (
      SELECT DISTINCT ON (keyword_id) keyword_id,day,profile FROM data.rank_hit
      WHERE workspace_id=${site} AND day>=(extract(epoch FROM now())/86400)::int-60
      ORDER BY keyword_id,day DESC,profile),
    hits AS (
      SELECT regexp_replace(lower(h.host),'^www\.','') AS host,h.keyword_id,min(h.organic) AS pos
      FROM data.rank_hit h JOIN latest l ON l.keyword_id=h.keyword_id AND l.day=h.day AND l.profile=h.profile
      WHERE h.workspace_id=${site} AND h.organic IS NOT NULL AND h.organic<=20
      GROUP BY 1,2),
    mine AS (SELECT DISTINCT keyword_id FROM hits WHERE host=${own} OR host LIKE ${'%.' + own}),
    results AS (
      SELECT host,count(*) AS keywords,count(*) FILTER (WHERE keyword_id IN (SELECT keyword_id FROM mine)) AS shared,
        min(pos) AS best FROM hits WHERE host<>${own} AND host NOT LIKE ${'%.' + own} GROUP BY host),
    named AS (
      SELECT regexp_replace(lower(body->>'domain'),'^www\.','') AS host,'brain' AS origin,NULL::text AS label,NULL::text AS day
      FROM data.document WHERE workspace_id=${site} AND kind='competitor' AND body->>'domain' IS NOT NULL
      UNION ALL SELECT host,'ranking',label,NULL FROM data.competitor WHERE workspace_id=${site} AND state='confirmed'
      UNION ALL SELECT host,'results',NULL,NULL FROM results
      UNION ALL SELECT regexp_replace(lower(body->>'domain'),'^www\.',''),'analysis',NULL,max(body->>'date')
      FROM data.document WHERE workspace_id=${site} AND kind='domainSnapshot' AND body->>'domain' IS NOT NULL
      GROUP BY 1)
    SELECT n.host AS domain,max(n.label) AS label,array_agg(DISTINCT n.origin ORDER BY n.origin) AS origins,
      coalesce(max(r.keywords),0) AS keywords,coalesce(max(r.shared),0) AS shared,max(r.best) AS best,
      max(n.day) AS analyzed
    FROM named n LEFT JOIN results r ON r.host=n.host
    WHERE n.host<>${own} AND n.host NOT LIKE ${'%.' + own}
      AND NOT n.host=ANY(${sql.param([...platforms])}::text[])
      AND NOT EXISTS(SELECT FROM unnest(${sql.param([...platforms])}::text[]) p WHERE n.host LIKE '%.'||p)
    GROUP BY n.host
    ORDER BY bool_or(n.origin IN ('brain','ranking')) DESC,coalesce(max(r.shared),0) DESC,
      coalesce(max(r.keywords),0) DESC,n.host
    LIMIT ${limit}`)
  return z.array(Rival).parse(result.rows)
}

// The newest stored domain analysis of a domain in the market, within the window.
export async function storedSnapshot(
  tx: Tx,
  site: string,
  domain: string,
  market: string,
  language: string,
  sinceDay: string,
) {
  try {
    return await tx.transaction(async (sp) => {
      const result = await sp.execute(sql`SELECT body->'rows' AS rows FROM data.document
        WHERE workspace_id=${site} AND kind='domainSnapshot' AND body->>'domain'=${domain}
          AND body#>>'{market,market}'=${market} AND body#>>'{market,language}'=${language}
          AND body->>'date'>=${sinceDay}
        ORDER BY body->>'date' DESC LIMIT 1`)
      const rows = result.rows[0]?.rows
      return rows === undefined ? null : z.array(z.record(z.string(), z.unknown())).parse(rows)
    })
  } catch (error) {
    if (sqlState(error) === '42501') return null
    throw error
  }
}

// Wake-up of the worker for one task, recorded in the caller's transaction.
export const Delivery = z.strictObject({
  v: z.literal(1),
  id: z.uuid(),
  workspaceId: z.uuid(),
  organizationId: z.uuid(),
})
export type Delivery = z.infer<typeof Delivery>
export async function enqueue(
  tx: Tx,
  queue: Database['queue'],
  task: { id: string; workspaceId: string; organizationId: string },
) {
  const message = Delivery.parse({ v: 1, ...task })
  const queued = await queue.send(discoveryQueue, message, {
    id: message.id,
    db: fromDrizzle(tx, sql),
  })
  if (queued !== message.id) throw new Error('Discovery delivery was not recorded')
}
