import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { DiscoveryBudget } from '@crawlfoundry/contracts/keyword-discovery'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { files } from './history.ts'

// Storage of keyword discovery. User calls run inside the caller's module
// transaction and RLS. Runner calls run without a user and only reach the
// workspace of the leased task (data.discovery_lease_site).
export const supported = files.includes('keyword_discovery.sql')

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
  candidates: z.coerce.number().int().optional(),
  measured: z.coerce.number().int().optional(),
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
    RETURNING id,number,seeds,market,language,groups,sources,created_at,updated_at`)
  return Run.parse(result.rows[0])
}

const runColumns = sql`r.id,r.number,r.seeds,r.market,r.language,r.groups,r.sources,r.created_at,r.updated_at,
  (SELECT count(*) FROM data.discovery_candidate c WHERE c.workspace_id=r.workspace_id AND c.run_id=r.id) AS candidates,
  (SELECT count(*) FROM data.discovery_candidate c JOIN data.discovery_metric m ON m.workspace_id=c.workspace_id
    AND m.market=r.market AND m.language=r.language AND m.key=c.key
    WHERE c.workspace_id=r.workspace_id AND c.run_id=r.id) AS measured`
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
export async function listRuns(tx: Tx, site: string) {
  const result = await tx.execute(
    sql`SELECT ${runColumns} FROM data.discovery_run r WHERE r.workspace_id=${site} ORDER BY r.number DESC LIMIT 100`,
  )
  return z.array(Run).parse(result.rows)
}
export async function updateRun(
  tx: Tx,
  site: string,
  id: string,
  change: { seeds?: string[]; sources?: Record<string, unknown> },
  now: number,
) {
  // Source states merge key by key, so the runner and a request never drop each other's state.
  await tx.execute(sql`UPDATE data.discovery_run SET
    seeds=${change.seeds ? sql`${JSON.stringify(change.seeds)}::jsonb` : sql`seeds`},
    sources=sources||${JSON.stringify(change.sources ?? {})}::jsonb,
    updated_at=greatest(updated_at,${now})
    WHERE workspace_id=${site} AND id=${id}`)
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

const CandidateRow = z.object({
  key: z.string(),
  phrase: z.string(),
  words: z.coerce.number().int(),
  question: z.string().nullable(),
  sources: z.array(z.string()),
  provenance: z.array(z.record(z.string(), z.unknown())),
  created_at: z.coerce.number(),
  volume: z.coerce.number().nullable(),
  difficulty: z.coerce.number().nullable(),
  competition: z.coerce.number().nullable(),
  cpc_minor: z.coerce.number().nullable(),
  cpc_currency: z.string().nullable(),
  intent: z.string().nullable(),
  trend: z.array(z.object({ month: z.string(), volume: z.number() })).nullable(),
  measured_at: z.coerce.number().nullable(),
})
export type CandidateRow = z.infer<typeof CandidateRow>
export async function candidates(tx: Tx, site: string, run: RunRow) {
  const result =
    await tx.execute(sql`SELECT c.key,c.phrase,c.words,c.question,c.sources,c.provenance,c.created_at,
      m.volume,m.difficulty,m.competition,m.cpc_minor,m.cpc_currency,m.intent,m.trend,m.measured_at
    FROM data.discovery_candidate c LEFT JOIN data.discovery_metric m ON m.workspace_id=c.workspace_id
      AND m.market=${run.market} AND m.language=${run.language} AND m.key=c.key
    WHERE c.workspace_id=${site} AND c.run_id=${run.id} ORDER BY c.key LIMIT 10000`)
  return z.array(CandidateRow).parse(result.rows)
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
  found: z.coerce.number().int(),
  created_at: z.coerce.number(),
  expires_at: z.coerce.number().nullable(),
  accepted_at: z.coerce.number().nullable(),
  finished_at: z.coerce.number().nullable(),
  issue: z.enum(['unavailable', 'provider', 'limit', 'not_exposed']).nullable(),
})
export type TaskRow = z.infer<typeof TaskRow>
const taskColumns = sql`id,run_id,kind,state,plan,progress,maximum_cents,charged_cents,found,created_at,expires_at,accepted_at,finished_at,issue`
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
    .enum(['ok', 'replay', 'conflict', 'expired', 'budget', 'limit', 'not_found'])
    .parse(result.rows[0]?.value)
}
export async function budget(tx: Tx, s: Scope): Promise<DiscoveryBudget> {
  const result = await tx.execute(sql`SELECT data.discovery_budget_view(${s.site}) AS value`)
  const value = z
    .object({
      monthlyCents: z.int(),
      spentCents: z.coerce.number().int(),
      version: z.int(),
      canManage: z.boolean(),
    })
    .parse(result.rows[0]?.value)
  const spent = Math.min(value.spentCents, 2147483647)
  return DiscoveryBudget.parse({
    ...value,
    spentCents: spent,
    remainingCents: Math.max(0, value.monthlyCents - spent),
  })
}
export async function setBudget(tx: Tx, s: Scope, cents: number, expected: number) {
  const result = await tx.execute(
    sql`SELECT data.set_discovery_budget(${s.site},${cents},${expected}) AS value`,
  )
  return z.enum(['ok', 'conflict', 'invalid']).parse(result.rows[0]?.value)
}
export async function takeUsage(tx: Tx, s: Scope, perMinute: number) {
  const result = await tx.execute(sql`SELECT data.take_discovery_usage(${s.site},${perMinute}) AS value`)
  return result.rows[0]?.value === true
}

const Cell = z.object({
  order_id: z.uuid(),
  prompt: z.string(),
  seed: z.string(),
  provider: z.string(),
  model: z.string(),
  state: z.enum(['ok', 'no_search', 'not_exposed', 'failed']),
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

// Runner side. A lease binds the transaction to one task and its workspace.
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
  maximumCents: z.int(),
})
export type Claimed = z.infer<typeof Claimed>
export async function claim(tx: Tx, lease: string) {
  const result = await tx.execute(sql`SELECT data.claim_discovery_task(${lease}) AS value`)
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
export async function renew(tx: Tx, id: string, progress: object, found: number, now: number) {
  await tx.execute(sql`UPDATE data.discovery_task SET progress=progress||${JSON.stringify(progress)}::jsonb,
    found=least(100000,${found}),lease_until=${now + 120000} WHERE id=${id}`)
}
export async function finish(
  tx: Tx,
  id: string,
  outcome: {
    state: 'completed' | 'partial' | 'failed' | 'unresolved'
    chargedCents: number | null
    found: number
    issue: TaskRow['issue']
    progress: object
  },
  now: number,
) {
  await tx.execute(sql`UPDATE data.discovery_task SET state=${outcome.state},charged_cents=${outcome.chargedCents},
    found=least(100000,${outcome.found}),issue=${outcome.issue},progress=progress||${JSON.stringify(outcome.progress)}::jsonb,
    finished_at=${now},lease=NULL,lease_until=NULL WHERE id=${id}`)
}
export async function settleUsage(tx: Tx, id: string, costCents: number) {
  await tx.execute(sql`SELECT app.settle_provider_usage(${id},${costCents})`)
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

// Search Console queries of the workspace, when that module is on. The call
// runs in a savepoint: a refusal must not end the surrounding transaction.
export async function searchQueries(tx: Tx, site: string, needle: string | null) {
  try {
    return await tx.transaction(async (sp) => {
      const result = await sp.execute(sql`SELECT data.list_search_rows(${site},NULL,NULL,NULL,'query',
        ${needle}::text,'all','all',NULL,NULL,'impressions','desc',1,1000) AS value`)
      const value = z
        .object({
          items: z.array(
            z.object({ name: z.string(), position: z.number().nullable(), page: z.string().optional() }),
          ),
        })
        .nullable()
        .safeParse(result.rows[0]?.value ?? null)
      return value.success ? (value.data?.items ?? []) : []
    })
  } catch {
    return null
  }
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
  } catch {
    return null
  }
}
