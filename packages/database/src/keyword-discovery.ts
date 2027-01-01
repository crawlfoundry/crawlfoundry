import { demandFor, demandColumns } from './question-demand.ts'
import { questionMarks, questionPatterns } from '@crawlfoundry/contracts/question-text'
import { trackingDefaults } from './settings.ts'
import { excludes, researchDevice } from '@crawlfoundry/contracts/keyword-discovery'
import { rankingSeries } from './keyword-library.ts'
import { searchPosition } from './search-position.ts'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import {
  questionMeasures,
  KeywordLocal,
  type LinkStrength,
  MetricDetails,
} from '@crawlfoundry/contracts/keywords'
import { fanoutCells, ofRun, sharedSearches } from './discovery-tasks.ts'
import { researched } from './supplier-ideas.ts'
import { candidateState, localRow, localTrend } from './keyword-local.ts'

export * from './discovery-sources.ts'
export * from './discovery-tasks.ts'
export * from './discovery-review.ts'
export * from './discovery-edits.ts'

// Storage of keyword discovery. Origins and own positions are read from
// data.discovery_item, which leaves out what must stay in the app. User calls run inside the caller's module
// transaction and RLS. Worker calls run without a user and only reach the
// workspace of the leased task (data.discovery_lease_site). Task changes of
// the worker go through the definer functions of keyword_discovery_dispatch.sql.

// The most candidates of one run. Paging, enrichment and export stay within it.
export const candidateLimit = 5000

const Run = z.object({
  id: z.uuid(),
  number: z.coerce.number().int(),
  name: z.string().nullable(),
  pinned: z.boolean(),
  note: z.string().nullable(),
  seeds: z.array(z.string()),
  market: z.string(),
  language: z.enum(['de', 'en', 'fr', 'es']),
  groups: z.array(z.string()),
  sources: z.record(z.string(), z.unknown()),
  created_at: z.coerce.number(),
  updated_at: z.coerce.number(),
  enriched_at: z.coerce.number().nullable().optional(),
  candidates: z.coerce.number().int().optional(),
  hidden: z.coerce.number().int().optional(),
  measured: z.coerce.number().int().optional(),
  with_volume: z.coerce.number().int().optional(),
})
export type RunRow = z.infer<typeof Run>

export async function deletedRun(tx: Tx, number: number) {
  const { rows } = await tx.execute(sql`SELECT data.deleted_discovery_run(${number}) AS id`)
  return z.object({ id: z.uuid().nullable() }).parse(rows[0]).id
}
// The same research a moment ago. A program that repeats its request gets it back.
export async function recentRun(
  tx: Tx,
  site: string,
  input: { seeds: string[]; market: string; language: string; groups: string[] },
  since: number,
) {
  const { rows } = await tx.execute(sql`SELECT max(number)::int AS number FROM data.discovery_run
    WHERE workspace_id=${site} AND market=${input.market} AND language=${input.language}
      AND seeds=${JSON.stringify(input.seeds)}::jsonb AND groups=${sql.param(input.groups)}::text[] AND created_at>=${since}`)
  return z.object({ number: z.int().nullable() }).parse(rows[0]).number
}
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
      data.next_discovery_run(${s.site}),
      ${JSON.stringify(input.seeds)}::jsonb,${input.market},${input.language},${sql.param(input.groups)}::text[],
      ${JSON.stringify(input.sources)}::jsonb,${s.actor},${now},${now})
    RETURNING id,number,name,pinned,note,seeds,market,language,groups,sources,created_at,updated_at,enriched_at`)
  return Run.parse(result.rows[0])
}

const runMarket = { market: sql`r.market`, language: sql`r.language` }
const runInfo = sql`r.id,r.number,r.name,r.pinned,r.note,r.seeds,r.market,r.language,r.groups,
  CASE WHEN (SELECT data.discovery_question_rights()) ? ('q:'||(r.sources#>>'{ai_answers,last}'))
    THEN r.sources||jsonb_build_object('rejected',(SELECT coalesce(jsonb_object_agg(k,n),'{}'::jsonb) FROM (
      SELECT k,sum(v::bigint) AS n FROM (
        SELECT * FROM jsonb_each_text(r.sources->'rejected')
        UNION ALL SELECT * FROM jsonb_each_text(r.sources#>'{ai_answers,rejected}')
      ) counts(k,v) GROUP BY k
    ) totals)) ELSE r.sources-'ai_answers' END AS sources,r.created_at,r.updated_at,r.enriched_at`
// Count each candidate once. Workers only count bought figures.
const runCounts = (site: string, worker = false) => sql`CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE NOT c.hidden) AS candidates,count(*) FILTER (WHERE c.hidden) AS hidden,
    count(m.measured_at) FILTER (WHERE NOT c.hidden) AS measured,
    count(m.volume) FILTER (WHERE NOT c.hidden) AS with_volume
  FROM data.discovery_candidate c ${worker ? boughtJoin(runMarket) : metricJoin(runMarket, site)}
  WHERE c.workspace_id=r.workspace_id AND c.run_id=r.id
) counts`
export async function runByNumber(tx: Tx, site: string, number: number, totals = true) {
  const result = await tx.execute(
    sql`SELECT ${runInfo}${totals ? sql`,counts.*` : sql``} FROM data.discovery_run r
      ${totals ? runCounts(site) : sql``} WHERE r.workspace_id=${site} AND r.number=${number}`,
  )
  return result.rows[0] ? Run.parse(result.rows[0]) : undefined
}
export async function runById(tx: Tx, site: string, id: string, worker = false) {
  const result = await tx.execute(
    sql`SELECT ${runInfo},counts.* FROM data.discovery_run r ${runCounts(site, worker)}
      WHERE r.workspace_id=${site} AND r.id=${id}`,
  )
  return result.rows[0] ? Run.parse(result.rows[0]) : undefined
}
const Listed = Run.extend({
  spent_cents: z.coerce.number().int(),
  purchases: z.array(z.string()),
  found: z.array(z.object({ source: z.string(), found: z.coerce.number().int() })),
})
// One page of runs with spending, purchase kinds and candidates per source.
// Pinned ones come first, then the newest.
export async function listRuns(tx: Tx, site: string, page = 1, pageSize = 100, text?: string) {
  const wanted = text
    ? sql`r.workspace_id=${site} AND (${searchPosition(sql`r.name`, text)}>0
        OR EXISTS(SELECT FROM jsonb_array_elements_text(r.seeds) x WHERE ${searchPosition(sql`x`, text)}>0))`
    : sql`r.workspace_id=${site}`
  const result = await tx.execute(
    sql`SELECT ${runInfo},counts.*,
      (SELECT coalesce(sum(t.charged_cents),0) FROM data.discovery_task t
        WHERE t.workspace_id=r.workspace_id AND ${ofRun(sql`r.id`)} AND t.kind<>'collect') AS spent_cents,
      ARRAY(SELECT DISTINCT CASE t.kind WHEN 'supplier_ideas' THEN 'related' ELSE t.kind END AS kind FROM data.discovery_task t
        WHERE t.workspace_id=r.workspace_id AND ${ofRun(sql`r.id`)} AND t.kind<>'collect' AND t.accepted_at IS NOT NULL
        ORDER BY kind) AS purchases,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('source',x.s,'found',x.n) ORDER BY x.n DESC,x.s),'[]'::jsonb)
        FROM (SELECT s,count(*) AS n FROM data.discovery_item c,unnest(c.sources) s
          WHERE c.workspace_id=r.workspace_id AND c.run_id=r.id AND NOT c.hidden GROUP BY s) x) AS found
    FROM (SELECT r.id,r.workspace_id,r.number,r.name,r.pinned,r.note,r.seeds,r.market,r.language,
        r.groups,r.sources,r.created_at,r.updated_at,r.enriched_at FROM data.discovery_run r WHERE ${wanted}
      ORDER BY r.pinned DESC,r.number DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}) r
    ${runCounts(site)} ORDER BY r.pinned DESC,r.number DESC`,
  )
  const total = await tx.execute(sql`SELECT count(*) AS n FROM data.discovery_run r WHERE ${wanted}`)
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
  change: { seeds?: string[]; sources?: Record<string, unknown>; resultsChanged?: boolean },
  now: number,
) {
  // Source states merge key by key, so the worker and a request never drop each other's state.
  const seeds = change.seeds ? sql`${JSON.stringify(change.seeds)}::jsonb` : sql`seeds`
  const sources = sql`sources||${JSON.stringify(change.sources ?? {})}::jsonb`
  await tx.execute(sql`UPDATE data.discovery_run SET seeds=${seeds},sources=${sources},
    updated_at=greatest(updated_at,${now})
    WHERE workspace_id=${site} AND id=${id}
      AND ((seeds,sources) IS DISTINCT FROM (${seeds},${sources})
        OR (${change.resultsChanged ?? false} AND updated_at<${now}))`)
}
// A name or a note is no new result: updated_at stays, so the stored enrichment stays current.
export async function labelRun(
  tx: Tx,
  site: string,
  id: string,
  change: {
    name?: string | null | undefined
    pinned?: boolean | undefined
    note?: string | null | undefined
  },
) {
  const note = change.note === undefined ? sql`note` : sql`${change.note}::text`
  const name = change.name === undefined ? sql`name` : sql`${change.name}::text`
  const pinned = change.pinned === undefined ? sql`pinned` : sql`${change.pinned}::boolean`
  await tx.execute(sql`UPDATE data.discovery_run SET note=${note},name=${name},pinned=${pinned}
    WHERE workspace_id=${site} AND id=${id}
      AND (note,name,pinned) IS DISTINCT FROM (${note},${name},${pinned})`)
}
export async function pinnedRuns(tx: Tx, site: string) {
  const { rows } = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.discovery_run WHERE workspace_id=${site} AND pinned`,
  )
  return z.int().parse(rows[0]?.n)
}

export type CandidateInput = {
  key: string
  phrase: string
  words: number
  question: string | null
  sources: string[]
  provenance: object[]
}
export async function googleQuestionTerms(tx: Tx, s: Scope, link: string) {
  const result = await tx.execute(
    sql`SELECT data.google_question_terms(${s.site},${link}::uuid) AS terms`,
  )
  return z
    .strictObject({
      payer: z.string().min(1),
      availableCents: z.int().nonnegative(),
    })
    .nullable()
    .parse(result.rows[0]?.terms)
}

// Counters contain no rejected text. Increment in the same transaction as the rows.
export async function countRejected(
  tx: Tx,
  site: string,
  run: string,
  counts: Record<string, number | undefined>,
) {
  const values = Object.entries(counts).filter(([, n]) => n !== undefined && n > 0)
  if (!values.length) return
  const delta = JSON.stringify(Object.fromEntries(values))
  await tx.execute(sql`UPDATE data.discovery_run r SET sources=jsonb_set(r.sources,'{rejected}',
      coalesce(r.sources->'rejected','{}'::jsonb) || (
        SELECT jsonb_object_agg(k,coalesce((r.sources->'rejected'->>k)::bigint,0)+v::bigint)
        FROM jsonb_each_text(${delta}::jsonb) AS additions(k,v)))
    WHERE workspace_id=${site} AND id=${run}`)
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
  // Serialize the initial insert too, before merging a parallel delivery of the same key.
  await tx.execute(
    sql`SELECT id FROM data.discovery_run WHERE workspace_id=${site} AND id=${run} FOR NO KEY UPDATE`,
  )
  let inserted = 0
  let omitted = 0
  let changed = false
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500)
    const merged = await tx.execute(sql`SELECT data.merge_discovery_candidates(
      ${site},${run},${JSON.stringify(batch)}::jsonb) AS changed`)
    changed ||= merged.rows[0]?.changed === true
    const result = await tx.execute(sql`WITH input AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
        AS x(key text,phrase text,words int,question text,sources text[],provenance jsonb)),
    room AS (SELECT greatest(0,${limit}-data.discovery_size(${run})) AS n),
    missing AS (SELECT i.* FROM input i WHERE NOT EXISTS(SELECT FROM data.discovery_candidate c
      WHERE c.workspace_id=${site} AND c.run_id=${run} AND c.key=i.key)),
    fresh AS (SELECT * FROM missing ORDER BY key LIMIT (SELECT n FROM room)),
    added AS (
    INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,question,sources,provenance,created_at)
    SELECT ${run},${site},key,phrase,words,question,
      ARRAY(SELECT DISTINCT v FROM unnest(sources) v ORDER BY v),
      data.discovery_origins(provenance),
      ${now} FROM fresh ON CONFLICT DO NOTHING RETURNING 1)
    SELECT count(*)::int AS inserted, ((SELECT count(*) FROM missing)-(SELECT count(*) FROM fresh))::int AS overflow FROM added`)
    const added = z.int().parse(result.rows[0]?.inserted)
    inserted += added
    omitted += z.int().parse(result.rows[0]?.overflow)
  }
  if (omitted) await countRejected(tx, site, run, { run: omitted })
  return { inserted, changed: changed || inserted > 0 }
}

// A later part of the same order may have delivered the stronger spelling.
export async function alignSpellings(
  tx: Tx,
  site: string,
  run: RunRow,
  rows: CandidateInput[],
  order: string,
  startedAt: number,
) {
  const spellings = rows.map(({ key, phrase }) => ({ key, phrase }))
  await tx.execute(sql`UPDATE data.discovery_candidate c SET phrase=m.phrase
    FROM jsonb_to_recordset(${JSON.stringify(spellings)}::jsonb) AS i(key text,phrase text)
    JOIN data.discovery_metric m ON m.workspace_id=${site} AND m.market=${run.market} AND m.language=${run.language}
      AND m.key=i.key AND m.phrase=i.phrase
    WHERE c.workspace_id=${site} AND c.run_id=${run.id} AND c.key=i.key AND c.phrase<>m.phrase
      AND c.created_at>=${startedAt} AND c.provenance @> ${JSON.stringify([{ order }])}::jsonb`)
}

const metricColumns = sql`m.volume,m.difficulty,m.competition,m.cpc_minor,m.cpc_currency,m.intent,m.trend,
  m.measured_at,m.fetched_at,m.supplier,m.serp_links,m.additional_intents`
// A lookup by the full key for every candidate. A fresh run has no planner
// statistics yet, and a plain join then scans all metrics of the market per
// candidate. LIMIT 1 keeps the lookup from being flattened into that join.
const boughtJoin = (run: Parameters<typeof researched>[1]) =>
  sql`LEFT JOIN LATERAL (${researched(sql`c.workspace_id`, run, sql`c.key`)}) m ON true`
// A constant site lets PostgreSQL resolve the leading supplier once per statement.
function metricJoin(run: Parameters<typeof researched>[1], site: string) {
  return sql`CROSS JOIN LATERAL (${demandFor(sql`c.workspace_id`, run.market, run.language, sql`c.key`)}) qdm
  LEFT JOIN LATERAL (${researched(site, run, sql`c.key`)}) base ON true
  CROSS JOIN LATERAL (SELECT coalesce(base.volume,qdm.searches) AS volume,
    base.volume IS NULL AND qdm.searches IS NOT NULL AS from_answer,
    base.difficulty,base.competition,base.cpc_minor,base.cpc_currency,base.intent,base.trend,
    coalesce(base.measured_at,qdm.searched_at) AS measured_at,base.fetched_at,base.supplier,
    base.serp_links,base.additional_intents) m`
}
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
export const opportunityOf = (
  volume: SQL,
  difficulty: SQL,
  position: SQL,
) => sql`CASE WHEN ${volume} IS NULL
  THEN NULL ELSE floor(floor(least(1::float8,log(${volume}::float8+1)/5)*100+0.5)*0.5::float8
    +(CASE WHEN ${difficulty} IS NULL THEN 50 ELSE 100-${difficulty} END)*0.35::float8
    +(CASE WHEN ${position} IS NULL THEN 60 WHEN ${position}<=3 THEN 20 WHEN ${position}<=20 THEN 100 ELSE 60 END)*0.15::float8
    +0.5)::int END`
const opportunitySql = opportunityOf(sql`m.volume`, sql`m.difficulty`, sql`c.position`)

const CandidateRow = z.object({
  ...questionMeasures,
  from_answer: z.boolean().optional(),
  key: z.string(),
  phrase: z.string(),
  words: z.coerce.number().int(),
  question: z.string().nullable(),
  sources: z.array(z.string()),
  origins: z.array(z.object({ supplier: DataSupplier, at: z.number() })).nullish(),
  sharedSearch: z.object({ models: z.number(), prompt: z.string() }).optional(),
  provenance: z.array(z.record(z.string(), z.unknown())).transform((rows) => rows.slice(0, 12)),
  created_at: z.coerce.number(),
  saved: z.boolean(),
  hidden: z.boolean(),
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
  fetched_at: z.coerce.number().nullable(),
  supplier: DataSupplier.nullish(),
  serp_links: MetricDetails.serpLinks.nullable().catch(null),
  additional_intents: MetricDetails.additionalIntents.nullable().catch(null),
  opportunity: z.coerce.number().int().nullable(),
  local: KeywordLocal.optional(),
})
export type CandidateRow = z.infer<typeof CandidateRow>
// Use only visible order references. A compacted origin may have lost its supplier field.
const origins = sql`CASE WHEN 'related'=ANY(c.sources) THEN (
 SELECT jsonb_agg(x ORDER BY x.supplier) FROM (
 SELECT CASE t.kind WHEN 'supplier_ideas' THEN 'seranking' ELSE 'dataforseo' END AS supplier,
 max(coalesce(t.finished_at,t.accepted_at)) AS at
 FROM jsonb_array_elements(c.provenance) e JOIN data.discovery_task t ON t.id=(e->>'order')::uuid
 WHERE e->>'source'='related' AND t.workspace_id=c.workspace_id AND t.accepted_at IS NOT NULL
 AND ((t.kind='related' AND t.run_id=c.run_id) OR (t.kind='supplier_ideas' AND t.plan->>'run'=c.run_id::text))
 GROUP BY t.kind) x) END AS origins`
const candidateColumns = sql`c.key,c.phrase,c.words,c.question,c.sources,c.provenance,${origins},c.created_at,c.saved,c.hidden,
  c.position,c.position_url,c.position_source,c.topic,${metricColumns},${demandColumns},m.from_answer,${opportunitySql} AS opportunity`

type Range = { min?: number | undefined; max?: number | undefined } | undefined
export type CandidateFilter = {
  multipleModels?: true | undefined
  tab: 'all' | 'questions' | 'fanout' | 'new' | 'easy' | 'volume' | 'chances'
  sort: keyof typeof sorts
  desc: boolean
  volume?: Range
  trend?: Range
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
  // Only the hidden rows. Otherwise they are left out, unless one phrase is asked for.
  hidden?: boolean | undefined
  groupedQuestions?: true | undefined
  onlyQuestions?: boolean | undefined
  // Question words such as "wie". A row matches one of them.
  questions?: string[] | undefined
  topic?: string | undefined
  topics?: (string | null)[] | undefined
  // Folded text the key begins with, or equals.
  starts?: string | undefined
  exact?: string | undefined
  // Keys that are left out.
  except?: string[] | undefined
  place?: number | undefined
  onlyOpen?: boolean | undefined
}
function within(column: SQL, range: Range) {
  if (!range) return sql`true`
  return sql`(${column} IS NOT NULL${range.min === undefined ? sql`` : sql` AND ${column}>=${range.min}`}${
    range.max === undefined ? sql`` : sql` AND ${column}<=${range.max}`
  })`
}
// Match trendChange before paging, including Math.round for negative halves.
function trendJoin(q: CandidateFilter) {
  if (!q.trend && q.sort !== 'trend') return sql``
  const series = q.place === undefined ? sql`m.trend` : localTrend
  return sql` LEFT JOIN LATERAL (
    SELECT floor((last_volume-first_volume)/nullif(first_volume,0)*100+0.5) AS change
    FROM (SELECT (${series} -> -1->>'volume')::float8 AS last_volume,
      (array_agg((point->>'volume')::float8 ORDER BY point->>'month',n) FILTER (
        WHERE (point->>'month')::date IN ((${series} -> -1->>'month')::date-interval '12 months',
          (${series} -> -1->>'month')::date-interval '11 months')))[1] AS first_volume
      FROM jsonb_array_elements(${series}) WITH ORDINALITY AS points(point,n)) compared
  ) yoy ON true`
}
function trendColumn(q: CandidateFilter) {
  return q.sort === 'trend' ? sql`,yoy.change AS trend_change` : sql``
}
function filters(q: CandidateFilter, run: RunRow) {
  const parts: SQL[] = [
    within(sql`m.volume`, q.volume),
    within(sql`yoy.change`, q.trend),
    within(sql`m.difficulty`, q.difficulty),
    within(sql`m.cpc_minor`, q.cpc),
    within(sql`c.words`, q.words),
  ]
  if (q.intent?.length) parts.push(sql`m.intent=ANY(${sql.param(q.intent)}::text[])`)
  for (const term of q.include ?? []) parts.push(sql`strpos(c.key,${term})>0`)
  if (q.sources?.length) parts.push(sql`c.sources&&${sql.param(q.sources)}::text[]`)
  if (q.order) parts.push(sql`c.provenance @> ${JSON.stringify([{ order: q.order }])}::jsonb`)
  if (q.hidden) parts.push(sql`c.hidden`)
  else if (!q.exact) parts.push(sql`NOT c.hidden`)
  if (q.onlyNew) parts.push(sql`NOT c.saved`)
  if (q.groupedQuestions) {
    const phrase = sql`lower(normalize(c.phrase, NFKC))`
    parts.push(sql`(c.question IS NOT NULL OR strpos(${questionMarks},right(${phrase},1))>0
      OR ${phrase} ~ ${questionPatterns[run.language]})`)
  } else if (q.onlyQuestions) parts.push(sql`c.question IS NOT NULL`)
  if (q.questions?.length) parts.push(sql`c.question=ANY(${sql.param(q.questions)}::text[])`)
  if (q.topic) parts.push(sql`c.topic=${q.topic}`)
  if (q.topics?.length)
    parts.push(
      sql`(c.topic=ANY(${sql.param(q.topics)}::text[])${q.topics.includes(null) ? sql` OR c.topic IS NULL` : sql``})`,
    )
  if (q.starts) parts.push(sql`starts_with(c.key,${q.starts})`)
  if (q.exact) parts.push(sql`c.key=${q.exact}`)
  if (q.except?.length) parts.push(sql`NOT c.key=ANY(${sql.param(q.except)}::text[])`)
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
  // As the table shows the place: rounded.
  chances: sql`(f.position IS NOT NULL AND round(f.position) BETWEEN 4 AND 20)`,
}
const ownClicks = sql`(SELECT max((e->>'clicks')::numeric) FROM jsonb_array_elements(c.provenance) e
  WHERE e->>'source'='search_console') AS own_clicks`
const sorts = {
  trend: sql`f.trend_change`,
  volume: sql`f.volume`,
  difficulty: sql`f.difficulty`,
  cpc: sql`f.cpc_minor`,
  phrase: sql`lower(f.phrase) COLLATE "C"`,
  words: sql`f.words`,
  opportunity: sql`f.opportunity`,
  position: sql`f.position`,
  clicks: sql`f.own_clicks`,
  created: sql`f.created_at`,
  local: sql`f.lv_volume`,
  localCpc: sql`f.lv_cpc`,
}
// Rows without a value always come last. Ties fall back to the key.
function order(q: CandidateFilter) {
  const column = sorts[q.sort]
  const models = q.multipleModels ? sql`f.models DESC,` : sql``
  return sql`${models}(${column}) IS NULL,${column} ${q.desc ? sql`DESC` : sql`ASC`},f.key COLLATE "C"`
}
// Match only the bounded candidate set. Identity keys have lost punctuation.
async function excluded(tx: Tx, site: string, run: RunRow, q: CandidateFilter) {
  if (q.exact || q.order || q.hidden) return sql`false`
  const terms = q.exclude ?? (await trackingDefaults(tx, site)).excludeTerms
  if (!terms.length) return sql`false`
  const matches = excludes(terms)
  const result = await tx.execute(sql`SELECT key,phrase FROM data.discovery_item
    WHERE workspace_id=${site} AND run_id=${run.id} AND NOT hidden AND NOT saved`)
  const keys = z
    .array(Basic)
    .parse(result.rows)
    .filter((row) => matches(row.phrase))
    .map((row) => row.key)
  if (!keys.length) return sql`false`
  return sql`(c.key=ANY(${sql.param(keys)}::text[]) AND NOT c.saved AND m.measured_at IS NULL
    AND NOT jsonb_path_exists(c.provenance,'$[*].order')
    AND NOT EXISTS(SELECT FROM data.keyword k WHERE k.workspace_id=c.workspace_id
      AND k.market=${run.market} AND k.language=${run.language} AND k.normalized=data.volume_key(c.phrase))
    AND NOT EXISTS(SELECT FROM data.local_volume v WHERE v.workspace_id=c.workspace_id
      AND v.market=${run.market} AND v.language=${run.language} AND v.key=data.volume_key(c.phrase)))`
}
async function matrixJoin(tx: Tx, site: string, run: RunRow, q: CandidateFilter) {
  if (!q.multipleModels) return { join: sql``, columns: sql`` }
  const shared = sharedSearches(await fanoutCells(tx, site, run.id))
  return {
    join: sql` JOIN jsonb_to_recordset(${JSON.stringify(shared)}::jsonb) AS searches(key text,models int,prompt text) ON searches.key=c.key AND 'fanout'=ANY(c.sources)`,
    columns: sql`,searches.models,searches.prompt`,
  }
}
function filtered(
  site: string,
  run: RunRow,
  q: CandidateFilter,
  omit: SQL,
  matrix: Awaited<ReturnType<typeof matrixJoin>>,
) {
  return sql`SELECT ${candidateColumns}${matrix.columns},${ownClicks}${trendColumn(q)}${localColumns(q)}${localRow(q, candidateState)}
    FROM data.discovery_item c ${metricJoin(run, site)}${localJoin(run, q)}${trendJoin(q)}${matrix.join}
    WHERE c.workspace_id=${site} AND c.run_id=${run.id} AND ${filters(q, run)} AND NOT ${omit}`
}

const Facets = z.object({
  excluded: z.coerce.number().int(),
  total: z.coerce.number().int(),
  rows: z.array(CandidateRow),
  tabs: z.object({
    all: z.coerce.number().int(),
    questions: z.coerce.number().int(),
    fanout: z.coerce.number().int(),
    new: z.coerce.number().int(),
    easy: z.coerce.number().int(),
    volume: z.coerce.number().int(),
    chances: z.coerce.number().int(),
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
  q: CandidateFilter & { page: number; pageSize: number; offset?: number | undefined },
) {
  const matrix = await matrixJoin(tx, site, run, q)
  const omit = await excluded(tx, site, run, q)
  const offset = q.offset ?? (q.page - 1) * q.pageSize
  // f holds only the narrow columns that filters, sorts and facets need. The
  // full rows are read for the keys of the page alone.
  const result =
    await tx.execute(sql`WITH matches AS MATERIALIZED (SELECT ${omit} AS omitted,c.key,c.phrase,c.words,c.question,
      c.sources,c.saved,c.terms,c.created_at,c.position,m.volume,m.difficulty,m.cpc_minor,m.intent,
      ${opportunitySql} AS opportunity,${ownClicks}${trendColumn(q)},
      ARRAY(SELECT DISTINCT e->>'order' FROM jsonb_array_elements(c.provenance) e WHERE e ? 'order') AS orders${localColumns(q)}${matrix.columns}
      FROM data.discovery_item c ${metricJoin(run, site)}${localJoin(run, q)}${trendJoin(q)}${matrix.join}
      WHERE c.workspace_id=${site} AND c.run_id=${run.id} AND ${filters(q, run)}),
    f AS MATERIALIZED (SELECT * FROM matches WHERE NOT omitted),
    p AS (SELECT f.key${q.multipleModels ? sql`,jsonb_build_object('models',f.models,'prompt',f.prompt) AS "sharedSearch"` : sql``},row_number() OVER (ORDER BY ${order(q)}) AS ord FROM f WHERE ${tabs[q.tab]}
      ORDER BY ord LIMIT ${q.pageSize} OFFSET ${offset})
    SELECT (SELECT count(*) FROM matches f WHERE omitted AND ${tabs[q.tab]}) AS excluded,
      (SELECT count(*) FROM f WHERE ${tabs[q.tab]}) AS total,
      (SELECT coalesce(jsonb_agg(to_jsonb(r)-'ord' ORDER BY r.ord),'[]'::jsonb) FROM
        (SELECT ${candidateColumns}${localRow(q, candidateState)}${q.multipleModels ? sql`,p."sharedSearch"` : sql``},p.ord FROM p CROSS JOIN LATERAL (SELECT * FROM data.discovery_item c
          WHERE c.run_id=${run.id} AND c.key=p.key AND c.workspace_id=${site} LIMIT 1) c ${metricJoin(run, site)}${localJoin(run, q)}) r) AS rows,
      ${
        q.place === undefined
          ? sql`NULL::jsonb`
          : sql`(SELECT jsonb_build_object('open',count(*) FILTER (WHERE f.lv_state='open'),'since',min(f.lv_at))
        FROM f WHERE ${tabs[q.tab]})`
      } AS local,
      (SELECT jsonb_build_object('all',count(*),'questions',count(*) FILTER (WHERE ${tabs.questions}),
        'fanout',count(*) FILTER (WHERE ${tabs.fanout}),'new',count(*) FILTER (WHERE ${tabs.new}),
        'easy',count(*) FILTER (WHERE ${tabs.easy}),'volume',count(*) FILTER (WHERE ${tabs.volume}),
        'chances',count(*) FILTER (WHERE ${tabs.chances})) FROM f) AS tabs,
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
  const result =
    await tx.execute(sql`WITH f AS (${filtered(site, run, q, await excluded(tx, site, run, q), await matrixJoin(tx, site, run, q))})
    SELECT * FROM f WHERE ${tabs[q.tab]} ORDER BY ${order(q)} LIMIT ${candidateLimit}`)
  return z.array(CandidateRow).parse(result.rows)
}
// Selected rows of a run, by key.
export async function candidatesByKey(tx: Tx, site: string, run: RunRow, keys: readonly string[]) {
  if (!keys.length) return []
  const result =
    await tx.execute(sql`SELECT ${candidateColumns} FROM data.discovery_item c ${metricJoin(run, site)}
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
    FROM data.discovery_item c ${metricJoin(run, site)}
    WHERE c.workspace_id=${site} AND c.run_id=${run.id} AND c.key<>${row.key} AND NOT c.hidden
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
  const selected = sql`SELECT k.id FROM data.keyword k
    WHERE k.workspace_id=${site} AND k.normalized=${normalized} AND k.market=${run.market}
      AND k.language=${run.language} AND k.location='' AND k.engine='google'
      AND k.device=${researchDevice}`
  const result = await tx.execute(sql`SELECT p.observed_at,p.position
    FROM (${rankingSeries(site, undefined, undefined, selected)}) p WHERE p.position IS NOT NULL
    ORDER BY p.observed_at DESC,(p.source='provider') DESC LIMIT 30`)
  return z
    .array(z.object({ observed_at: z.coerce.number(), position: z.coerce.number() }))
    .parse(result.rows)
}
// Count every occupied slot, including candidates hidden from this caller.
export async function discoverySize(tx: Tx, run: string) {
  const { rows } = await tx.execute(sql`SELECT data.discovery_size(${run}) AS used`)
  return z.int().parse(rows[0]?.used)
}

// Keys and phrases of a run, for quotes and with the hidden ones for the enrichment.
const Basic = z.object({ key: z.string(), phrase: z.string() })
export async function candidateKeys(tx: Tx, site: string, run: string, hidden = false) {
  const result = await tx.execute(sql`SELECT key,phrase FROM data.discovery_candidate
    WHERE workspace_id=${site} AND run_id=${run} AND (${hidden} OR NOT hidden) ORDER BY key LIMIT ${candidateLimit}`)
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
  own: z.boolean(),
  members: z.coerce.number().int(),
  volume: z.coerce.number().nullable(),
  measured: z.coerce.number().int(),
  difficulty: z.coerce.number().int().nullable(),
  best: z.coerce.number().nullable(),
  examples: z.array(z.string()),
})
// Topics of a run with their current metrics: its own ones, then the computed ones in the stored order.
export async function topics(tx: Tx, site: string, run: RunRow) {
  const result = await tx.execute(sql`WITH t AS (
      SELECT id,name,true AS own,row_number() OVER (ORDER BY created_at,id) AS rank FROM data.discovery_own_topic
        WHERE workspace_id=${site} AND run_id=${run.id}
      UNION ALL SELECT id,name,false,rank FROM data.discovery_topic WHERE workspace_id=${site} AND run_id=${run.id})
    SELECT t.id,t.name,t.own,count(c.key) AS members,sum(m.volume) AS volume,
      count(m.volume) AS measured,round(avg(m.difficulty)) AS difficulty,min(c.position) AS best,
      coalesce((array_agg(c.phrase ORDER BY m.volume DESC NULLS LAST,c.key COLLATE "C")
        FILTER (WHERE c.key IS NOT NULL))[1:5],'{}') AS examples
    FROM t LEFT JOIN data.discovery_item c
      ON c.workspace_id=${site} AND c.run_id=${run.id} AND c.topic=t.id AND NOT c.hidden
    ${metricJoin(run, site)}
    GROUP BY t.id,t.name,t.own,t.rank HAVING t.own OR count(c.key)>0 ORDER BY t.own DESC,t.rank LIMIT 500`)
  const unassigned = await tx.execute(sql`SELECT count(*) AS n FROM data.discovery_item
    WHERE workspace_id=${site} AND run_id=${run.id} AND topic IS NULL AND NOT hidden`)
  return {
    topics: z.array(TopicRow).parse(result.rows),
    unassigned: z.coerce
      .number()
      .int()
      .parse(unassigned.rows[0]?.n ?? 0),
  }
}
// Names of a run's topics.
export async function topicNames(tx: Tx, site: string, run: string, ids: readonly string[]) {
  if (!ids.length) return new Map<string, string>()
  const { rows } = await tx.execute(sql`SELECT id,name FROM data.discovery_topic
    WHERE workspace_id=${site} AND run_id=${run} AND id=ANY(${sql.param([...ids])}::text[])
    UNION ALL SELECT id,name FROM data.discovery_own_topic
    WHERE workspace_id=${site} AND run_id=${run} AND id=ANY(${sql.param([...ids])}::text[])`)
  return new Map(
    z
      .array(z.object({ id: z.string(), name: z.string() }))
      .parse(rows)
      .map((row) => [row.id, row.name]),
  )
}
// Keywords of a run per question word, with the five most searched ones.
export async function questionWords(tx: Tx, site: string, run: RunRow) {
  const { rows } = await tx.execute(sql`SELECT c.question AS word,count(*)::int AS count,
      sum(m.volume)::bigint AS volume,count(m.volume)::int AS measured,max(m.measured_at) AS at,
      (array_agg(c.phrase ORDER BY m.volume DESC NULLS LAST,c.key COLLATE "C"))[1:5] AS examples
    FROM data.discovery_candidate c ${metricJoin(run, site)}
    WHERE c.workspace_id=${site} AND c.run_id=${run.id} AND c.question IS NOT NULL AND NOT c.hidden
    GROUP BY c.question ORDER BY 2 DESC,c.question COLLATE "C" LIMIT 1000`)
  return z
    .array(
      z.object({
        word: z.string(),
        count: z.int(),
        volume: z.coerce.number().nullable(),
        measured: z.int(),
        at: z.coerce.number().nullable(),
        examples: z.array(z.string()),
      }),
    )
    .parse(rows)
}
// How many candidates of a run have a search volume, and the newest reading.
// What a program does not get to see of a research, without one of all figures of the website.
export const Held = z.array(z.enum(['keywords', 'figures', 'positions', 'search_console']))
export async function gaps(tx: Tx, run: string | null) {
  const { rows } = await tx.execute(sql`SELECT data.discovery_gaps(${run}) AS value`)
  return Held.parse(rows[0]?.value)
}
// Of these phrases the keys whose figures exist but stay in the app.
export async function heldFigures(tx: Tx, market: string, language: string, keys: string[]) {
  const { rows } = await tx.execute(
    sql`SELECT data.discovery_held(${market},${language},${sql.param(keys)}::text[]) AS value`,
  )
  return new Set(z.array(z.string()).parse(rows[0]?.value))
}
export async function measuredState(tx: Tx, site: string, run: RunRow) {
  const { rows } = await tx.execute(sql`SELECT count(*)::int AS total,count(m.volume)::int AS known,
      max(m.measured_at) AS at FROM data.discovery_candidate c ${metricJoin(run, site)}
    WHERE c.workspace_id=${site} AND c.run_id=${run.id} AND NOT c.hidden`)
  return z.object({ total: z.int(), known: z.int(), at: z.coerce.number().nullable() }).parse(rows[0])
}
const compared = {
  new: sql`b.key IS NULL`,
  gone: sql`a.key IS NULL`,
  both: sql`a.key IS NOT NULL AND b.key IS NOT NULL`,
}
// When AI models last answered for a run.
export async function fanoutAt(tx: Tx, site: string, run: string) {
  const { rows } = await tx.execute(
    sql`SELECT max(created_at) AS at FROM data.discovery_fanout WHERE workspace_id=${site} AND run_id=${run}`,
  )
  return z.coerce
    .number()
    .nullable()
    .parse(rows[0]?.at ?? null)
}
// Two runs of one market side by side: a is the run, b the other one. What one of them hides is left out.
export async function comparedRuns(
  tx: Tx,
  site: string,
  run: RunRow,
  other: RunRow,
  q: { side: keyof typeof compared; limit: number; offset: number },
) {
  const of = (id: string) =>
    sql`SELECT * FROM data.discovery_item WHERE workspace_id=${site} AND run_id=${id}`
  const { rows } = await tx.execute(sql`WITH a AS (${of(run.id)}),b AS (${of(other.id)}),
    pair AS MATERIALIZED (SELECT coalesce(a.key,b.key) AS key,coalesce(a.phrase,b.phrase) AS phrase,
        coalesce(a.saved,b.saved) AS saved,coalesce(a.position,b.position) AS position,
        (${compared.new}) AS is_new,(${compared.gone}) AS is_gone,(${compared.both}) AS is_both
      FROM a FULL JOIN b ON b.key=a.key WHERE a.hidden IS NOT TRUE AND b.hidden IS NOT TRUE),
    c AS MATERIALIZED (SELECT ${site}::uuid AS workspace_id,pair.* FROM pair WHERE ${sql.raw('is_' + q.side)}),
    r AS MATERIALIZED (SELECT c.key,c.phrase,c.saved,m.volume,m.difficulty,m.measured_at,
        ${opportunitySql} AS opportunity FROM c ${metricJoin(run, site)})
    SELECT (SELECT jsonb_build_object('new',count(*) FILTER (WHERE is_new),'gone',count(*) FILTER (WHERE is_gone),
        'both',count(*) FILTER (WHERE is_both)) FROM pair) AS sides,
      (SELECT jsonb_build_object('known',count(volume),'at',max(measured_at)) FROM r) AS state,
      (SELECT coalesce(jsonb_agg(to_jsonb(x)-'measured_at'-'ord' ORDER BY x.ord),'[]') FROM (
        SELECT r.*,row_number() OVER (ORDER BY r.volume DESC NULLS LAST,r.key COLLATE "C") AS ord
        FROM r ORDER BY ord LIMIT ${q.limit} OFFSET ${q.offset}) x) AS rows`)
  return z
    .object({
      sides: z.object({ new: z.int(), gone: z.int(), both: z.int() }),
      state: z.object({ known: z.int(), at: z.number().nullable() }),
      rows: z.array(
        z.object({
          key: z.string(),
          phrase: z.string(),
          saved: z.boolean(),
          volume: z.number().nullable(),
          difficulty: z.number().nullable(),
          opportunity: z.number().nullable(),
        }),
      ),
    })
    .parse(rows[0])
}

export type MetricInput = {
  key: string
  phrase: string
  volume: number | null
  difficulty: number | null
  competition: number | null
  cpc: { minor: number; currency: string } | null
  intent: string | null
  serpLinks?: LinkStrength
  trend: { month: string; volume: number }[]
  measuredAt: number
  fetchedAt?: number
}
// A program does not see every stored figure, so it only adds missing ones (onlyMissing).
export async function upsertMetrics(
  tx: Tx,
  site: string,
  market: string,
  language: string,
  rows: readonly MetricInput[],
  { onlyMissing = false } = {},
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
  let changed = false
  for (let i = 0; i < list.length; i += 500) {
    const batch = list.slice(i, i + 500).map((r) => ({
      ...r,
      cpc_minor: r.cpc?.minor ?? null,
      cpc_currency: r.cpc?.currency ?? null,
    }))
    const result = await tx.execute(sql`INSERT INTO data.discovery_metric AS m
      (workspace_id,market,language,key,phrase,volume,difficulty,competition,cpc_minor,cpc_currency,intent,
        trend,measured_at,fetched_at,serp_links)
      SELECT ${site},${market},${language},key,phrase,volume,difficulty,competition,cpc_minor,cpc_currency,intent,
        coalesce(trend,'[]'::jsonb),"measuredAt",coalesce("fetchedAt","measuredAt"),"serpLinks"
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS x(key text,phrase text,volume bigint,
        difficulty smallint,competition smallint,cpc_minor int,cpc_currency text,intent text,trend jsonb,
        "measuredAt" bigint,"fetchedAt" bigint,"serpLinks" jsonb)
      ON CONFLICT (workspace_id,market,language,key) ${
        onlyMissing
          ? sql`DO NOTHING`
          : sql`DO UPDATE SET fetched_at=greatest(m.fetched_at,m.measured_at,excluded.fetched_at),
        (phrase,volume,difficulty,competition,cpc_minor,cpc_currency,intent,trend,measured_at,serp_links)=(
          SELECT (v.r).phrase,(v.r).volume,(v.r).difficulty,(v.r).competition,(v.r).cpc_minor,
            (v.r).cpc_currency,(v.r).intent,(v.r).trend,(v.r).measured_at,coalesce((v.r).serp_links,m.serp_links)
          FROM (SELECT CASE WHEN (m.measured_at,coalesce(m.volume,-1))>(excluded.measured_at,coalesce(excluded.volume,-1))
            THEN m ELSE excluded END AS r) v)
      WHERE coalesce(m.fetched_at,m.measured_at)<excluded.fetched_at
         OR ((m.measured_at,coalesce(m.volume,-1))<=(excluded.measured_at,coalesce(excluded.volume,-1))
           AND (m.phrase,m.volume,m.difficulty,m.competition,m.cpc_minor,m.cpc_currency,m.intent,m.trend,m.measured_at,m.serp_links)
             IS DISTINCT FROM (excluded.phrase,excluded.volume,excluded.difficulty,excluded.competition,
               excluded.cpc_minor,excluded.cpc_currency,excluded.intent,excluded.trend,excluded.measured_at,
               coalesce(excluded.serp_links,m.serp_links)))`
      }`)
    changed ||= (result.rowCount ?? 0) > 0
  }
  return changed
}
export async function metricTimes(tx: Tx, site: string, run: RunRow, keys: string[]) {
  if (!keys.length) return new Map<string, number>()
  const wanted = sql`workspace_id=${site} AND market=${run.market} AND language=${run.language}
    AND key=ANY(${sql.param(keys)}::text[])`
  const { rows } = await tx.execute(sql`SELECT key,max(fetched_at) AS at FROM (
      SELECT key,coalesce(fetched_at,measured_at) AS fetched_at FROM data.discovery_metric WHERE ${wanted}
      UNION ALL SELECT key,measured_at FROM data.supplier_idea WHERE ${wanted} AND volume IS NOT NULL
    ) measurements GROUP BY key`)
  const times = z.array(z.object({ key: z.string(), at: z.coerce.number() })).parse(rows)
  return new Map(times.map((r) => [r.key, r.at]))
}
// Search volumes of folded phrases in the market of a run.
export async function volumes(tx: Tx, site: string, run: RunRow, keys: readonly string[]) {
  if (!keys.length) return new Map<string, number | null>()
  const result =
    await tx.execute(sql`SELECT w.key,m.volume FROM unnest(${sql.param([...keys])}::text[]) w(key)
    CROSS JOIN LATERAL (${researched(sql`${site}::uuid`, run, sql`w.key`)}) m`)
  const rows = z
    .array(z.object({ key: z.string(), volume: z.coerce.number().nullable() }))
    .parse(result.rows)
  return new Map(rows.map((r) => [r.key, r.volume]))
}
