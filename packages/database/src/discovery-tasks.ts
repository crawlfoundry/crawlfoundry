import { sql, type SQL } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import { z } from 'zod'
import { type Database, type Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { discoveryQueue } from './queue.ts'
import { Cents } from '@crawlfoundry/contracts/access'
import { ConnectOrderProduct } from '@crawlfoundry/contracts/connect-installation'
import { DiscoveryIssue, DiscoveryOrder, fold } from '@crawlfoundry/contracts/keyword-discovery'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'

export const TaskRow = z.object({
  id: z.uuid(),
  // Null for market data that belongs to no research (serp_lookups.sql, market_orders.sql). A purchase
  // of the second supplier names its research in the plan (supplier_ideas.sql).
  run_id: z.uuid().nullable(),
  kind: z.enum([
    'collect',
    'metrics',
    'related',
    'competitor',
    'fanout',
    'serps',
    'serp_history',
    'target_check',
    'search_trends',
    'business_profiles',
    'business_reviews',
    // Purchases of the second supplier, one kind for each kind of data (data_suppliers.sql).
    'supplier_metrics',
    'supplier_ideas',
    'supplier_domain',
    'supplier_links',
  ]),
  state: z.enum([
    'quoted',
    'queued',
    'running',
    'completed',
    'partial',
    'failed',
    'unresolved',
    'expired',
    'cancelled',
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
  issue: DiscoveryIssue.nullable(),
  // The account of the operator refused the order (failure_supplier.sql). Only they get this.
  account_issue: DiscoveryOrder.pick({ supplier: true, reason: true }).nullable(),
  // A queued or running task its starter or a manager may stop (paid_cancel.sql).
  can_cancel: z.boolean(),
})
export type TaskRow = z.infer<typeof TaskRow>
export async function discoveryEpoch(tx: Tx, binding: object, domainRows: number, linked = false) {
  const result = await tx.execute(sql`SELECT app.config('epoch') AS epoch
    WHERE data.discovery_profile(${JSON.stringify(binding)}::jsonb,${linked ? -1 : domainRows})`)
  return z.uuid().safeParse(result.rows[0]?.epoch).data
}
export const RelayParts = z.array(
  z.strictObject({
    product: ConnectOrderProduct,
    operation: z.uuid(),
    totalUsd: z.string(),
  }),
)

export async function questionSource(tx: Tx, s: Scope, link: string, ai: boolean) {
  const { rows } = await tx.execute(
    sql`SELECT data.connect_question_source(${s.site},${link}::uuid,${ai}) AS offered`,
  )
  return rows[0]?.offered === true
}

export async function connectTerms(tx: Tx, s: Scope, id: string, kind: string, plan: object) {
  const result = await tx.execute(sql`SELECT data.connect_terms(
    ${s.site},${id},${kind},${JSON.stringify(plan)}::jsonb) AS terms`)
  return z
    .strictObject({
      parts: RelayParts,
      maximumCents: Cents,
      availableCents: Cents.nullable(),
      short: z.boolean(),
    })
    .nullable()
    .parse(result.rows[0]?.terms)
}

// Whether the balance covers this amount. The amount itself stays with billing.
export async function affordable(tx: Tx, s: Scope, maximumCents: number) {
  const result = await tx.execute(
    sql`SELECT billing.purchase_affordable(${s.site},${maximumCents}) AS ok`,
  )
  return result.rows[0]?.ok === true
}
const runOf = sql`CASE WHEN kind='supplier_ideas' THEN (plan->>'run')::uuid ELSE run_id END`
// The purchases of one research, whichever supplier delivers them.
export const ofRun = (run: SQL) =>
  sql`(run_id=${run} OR (kind='supplier_ideas' AND plan->>'run'=${run}::text))`
const taskColumns = sql`id,${runOf} AS run_id,kind,state,plan,progress,maximum_cents,charged_cents,held_cents,held_until,found,
  created_at,expires_at,accepted_at,finished_at,issue,
  (SELECT jsonb_build_object('supplier',source,'reason',progress->>'reason')
    FROM jobs.failure_supplier(id,state IN ('failed','partial') AND plan->>'channel'='selfhost'
      AND plan->>'meter'='dataforseo',progress->>'reason') source WHERE source IS NOT NULL) AS account_issue,
  coalesce(state IN ('queued','running') AND kind<>'collect'
    AND (actor=app.config('actor') OR app.cancel_manager(organization_id)),false) AS can_cancel`
export async function insertTask(
  tx: Tx,
  s: Scope,
  task: {
    id: string
    run: string | null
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
    WHERE workspace_id=${site} AND ${ofRun(sql`${run}::uuid`)} ORDER BY created_at DESC LIMIT 100`)
  return z.array(TaskRow).parse(result.rows)
}
export async function task(tx: Tx, site: string, id: string) {
  const result = await tx.execute(
    sql`SELECT ${taskColumns} FROM data.discovery_task WHERE workspace_id=${site} AND id=${id}`,
  )
  return result.rows[0] ? TaskRow.parse(result.rows[0]) : undefined
}
// Orders without a research that still deliver, whoever started them, with what they are about.
export async function openPlans<T>(tx: Tx, s: Scope, kind: TaskRow['kind'], Plan: z.ZodType<T>) {
  const { rows } = await tx.execute(sql`SELECT t.id,t.plan FROM data.discovery_task t
    WHERE t.workspace_id=${s.site} AND t.kind=${kind} AND t.state IN ('queued','running')
    ORDER BY t.accepted_at DESC,t.id LIMIT 100`)
  return z.array(z.object({ id: z.uuid(), plan: Plan })).parse(rows)
}
// The other orders of its kind since a price was made, whoever placed them and however they ended.
export async function orderedSince(tx: Tx, s: Scope, { id, kind, created_at: since }: TaskRow) {
  const { rows } = await tx.execute(sql`SELECT t.plan FROM data.discovery_task t
    WHERE t.workspace_id=${s.site} AND t.kind=${kind} AND t.id<>${id} AND t.accepted_at>=${since}`)
  return z
    .array(z.object({ plan: TaskRow.shape.plan }))
    .parse(rows)
    .map(({ plan }) => plan)
}
// Pricing reuses deliveries of this run. Admission checks overlapping orders across the website.
const ResearchOrder = TaskRow.pick({
  kind: true,
  state: true,
  plan: true,
  progress: true,
  accepted_at: true,
  found: true,
})
export async function researchOrders(
  tx: Tx,
  site: string,
  kind: 'metrics' | 'related' | 'competitor' | 'supplier_ideas',
  since: number,
  scope: { run: string } | { except: string },
) {
  const where = 'run' in scope ? ofRun(sql`${scope.run}::uuid`) : sql`id<>${scope.except}`
  const { rows } = await tx.execute(sql`SELECT kind,state,plan,progress,accepted_at,found
    FROM data.discovery_task WHERE workspace_id=${site} AND kind=${kind} AND ${where}
      AND accepted_at IS NOT NULL
      AND (state IN ('queued','running') OR accepted_at>=${since} OR finished_at>=${since})`)
  return z.array(ResearchOrder).parse(rows)
}
// Orders without a research that still run or ended lately, newest first.
export async function recent(tx: Tx, s: Scope, kinds: readonly TaskRow['kind'][], since: number) {
  const { rows } = await tx.execute(sql`SELECT ${taskColumns} FROM data.discovery_task
    WHERE workspace_id=${s.site} AND run_id IS NULL AND kind=ANY(${sql.param([...kinds])}::text[])
      AND accepted_at IS NOT NULL AND (state IN ('queued','running') OR finished_at>=${since} OR held_until IS NOT NULL)
    ORDER BY accepted_at DESC,id LIMIT 100`)
  return z.array(TaskRow).parse(rows)
}
// Parts of an agreement whose purchases without a research may not leave on this way.
export async function withheldParts(tx: Tx) {
  const { rows } = await tx.execute(
    sql`SELECT DISTINCT split_part(w.part,':',2) AS part FROM unnest(data.withheld_market()) w(part)`,
  )
  return z.array(z.object({ part: z.string() }).transform((row) => row.part)).parse(rows)
}
// Whether purchases of these kinds may leave in a file (market_files.sql).
export async function released(tx: Tx, kinds: readonly TaskRow['kind'][]) {
  const { rows } = await tx.execute(
    sql`SELECT data.purchases_released(${sql.param([...kinds])}::text[]) AS allowed`,
  )
  return rows[0]?.allowed === true
}
export async function busy(tx: Tx, site: string, run: string) {
  const result = await tx.execute(sql`SELECT EXISTS(SELECT FROM data.discovery_task
    WHERE workspace_id=${site} AND ${ofRun(sql`${run}::uuid`)} AND state IN ('queued','running')) AS busy`)
  return result.rows[0]?.busy === true
}
// Count outstanding expansion rows, including those from concurrent orders.
export async function plannedRows(tx: Tx, site: string, run: string) {
  const { rows } = await tx.execute(sql`SELECT coalesce(sum(greatest(0,(
      SELECT sum((r->>'limit')::int) FROM jsonb_array_elements(plan->'requests') r
    ) - found)),0) AS planned FROM data.discovery_task
    WHERE workspace_id=${site} AND ${ofRun(sql`${run}::uuid`)}
      AND kind IN ('related','competitor','supplier_ideas') AND state IN ('queued','running')`)
  return z.coerce.number().int().parse(rows[0]?.planned)
}

// The runs among ids with queued or running work.
export async function busyRuns(tx: Tx, site: string, runs: readonly string[]) {
  const result = await tx.execute(sql`SELECT DISTINCT ${runOf} AS run_id FROM data.discovery_task
    WHERE workspace_id=${site} AND (run_id=ANY(${sql.param([...runs])}::uuid[])
      OR (kind='supplier_ideas' AND plan->>'run'=ANY(${sql.param([...runs])}::text[]))) AND state IN ('queued','running')`)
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
        scope: z.enum([
          'installation',
          'person',
          'organization',
          'customer',
          'workspace',
          'host',
          'member',
        ]),
        period: z.enum(['daily', 'monthly', 'lifetime']),
        maximumCents: z.coerce.number().int(),
        usedCents: z.coerce.number().int(),
        // Null for a program: only people raise limits.
        canRaise: z
          .boolean()
          .nullish()
          .transform((may) => may === true),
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

// Distinct models in observed matrix cells. Repeated prompts and named searches do not count.
export function sharedSearches(
  cells: readonly Pick<z.infer<typeof Cell>, 'provider' | 'model' | 'prompt' | 'state' | 'queries'>[],
) {
  const rows = new Map<string, { models: Set<string>; prompt: string }>()
  for (const cell of cells) {
    if (cell.state !== 'ok') continue
    for (const phrase of cell.queries) {
      const key = fold(phrase)
      const row = rows.get(key) ?? { models: new Set<string>(), prompt: cell.prompt }
      row.models.add(JSON.stringify([cell.provider, cell.model]))
      rows.set(key, row)
    }
  }
  return [...rows].flatMap(([key, { models, prompt }]) =>
    models.size > 1 ? [{ key, models: models.size, prompt }] : [],
  )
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

export async function aiTerms(tx: Tx, site: string) {
  const { rows } = await tx.execute(sql`SELECT data.discovery_ai_offer(${site}) AS terms`)
  return z
    .discriminatedUnion('channel', [
      z.object({ channel: z.literal('connect') }),
      z.object({
        channel: z.enum(['selfhost', 'cloud']),
        accountHash: z.string(),
        version: z.int(),
        priceVersion: z.int(),
        eurPerUsd: z.string(),
      }),
    ])
    .nullable()
    .parse(rows[0]?.terms)
}

export async function currentQuestion(tx: Tx, id: string, lease: string, step: number) {
  const { rows } = await tx.execute(sql`SELECT data.discovery_ai_current(${id},${lease},${step}) AS ok`)
  return rows[0]?.ok === true
}

export async function settleQuestion(
  tx: Tx,
  id: string,
  lease: string,
  step: number,
  sale: string | null,
  cents: number,
  outcome: string,
) {
  const { rows } = await tx.execute(sql`SELECT data.discovery_ai_settle(
    ${id},${lease},${step},${sale},${cents},${outcome === 'completed' ? 'complete' : outcome}) AS ok`)
  return rows[0]?.ok === true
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
  runId: z.uuid().nullable(),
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
export async function claim(
  tx: Tx,
  lease: string,
  wanted: string | null,
  collectOnly = false,
  ai = false,
) {
  const result = await tx.execute(
    ai
      ? sql`SELECT data.claim_discovery_ai(${lease},${wanted}::uuid) AS value`
      : collectOnly
        ? sql`SELECT data.claim_free_discovery_task(${lease},${wanted}::uuid) AS value`
        : sql`SELECT data.claim_discovery_task(${lease},${wanted}::uuid) AS value`,
  )
  const value = result.rows[0]?.value
  if (value == null) return null
  const skipped = z.object({ skipped: z.uuid() }).safeParse(value)
  if (skipped.success) return 'skipped' as const
  const task = Claimed.parse(value)
  if (ai !== (task.kind === 'fanout') || (ai && !task.runId))
    throw new Error('Unexpected discovery lane')
  if (collectOnly && (task.kind !== 'collect' || task.runId === null || task.maximumCents !== 0))
    throw new Error('Unexpected discovery task for suggestions')
  return task
}
export async function bindLease(tx: Tx, id: string, lease: string) {
  await tx.execute(
    sql`SELECT set_config('cf.discovery_task',${id},true),set_config('cf.discovery_lease',${lease},true)`,
  )
  // Holds the task row until the commit, so a cancellation waits for this work (paid_cancel.sql).
  const result = await tx.execute(sql`SELECT data.hold_discovery_lease() AS site`)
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
  return z.enum(['ok', 'sent', 'lost', 'revoked', 'limit']).parse(result.rows[0]?.value)
}
export async function labsPermission(
  tx: Tx,
  id: string,
  lease: string,
  step: number,
  binding: object,
  request: object,
  maximumUsd: string,
  dispatch: boolean,
) {
  const result = await tx.execute(sql`SELECT data.discovery_labs(${id},${lease},${step},
    ${JSON.stringify(binding)}::jsonb,${JSON.stringify(request)}::jsonb,
    ${maximumUsd}::numeric,${dispatch}) AS value`)
  return z.enum(['ok', 'sent', 'lost', 'revoked']).parse(result.rows[0]?.value)
}
export async function answer(
  tx: Tx,
  id: string,
  lease: string,
  step: number,
  part: number,
  costEur: string | null,
  receipt?: ProviderReceipt,
) {
  if (costEur === null && !receipt) return false
  const result = await tx.execute(
    receipt
      ? sql`SELECT data.discovery_receipt(${id},${lease},${step},${part},${costEur}::numeric,${JSON.stringify(receipt)}::jsonb) AS ok`
      : sql`SELECT data.discovery_answer(${id},${lease},${step},${part},${costEur}::numeric) AS ok`,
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
  requireNew = false,
) {
  await tx.execute(sql`INSERT INTO data.discovery_fanout
    (order_id,run_id,workspace_id,prompt,seed,provider,model,state,queries,language,created_at)
    VALUES(${order},${run},${site},${cell.prompt},${cell.seed},${cell.provider},${cell.model},${cell.state},
      ${JSON.stringify(cell.queries)}::jsonb,${cell.language},${now})
    ${requireNew ? sql`` : sql`ON CONFLICT DO NOTHING`}`)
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
// The overview shows the newest 100. Pricing checks every open order of its kind.
const OpenOrder = TaskRow.pick({ id: true, kind: true, plan: true }).extend({
  run: z.uuid(),
  market: z.string(),
  language: z.string(),
})
export type OpenOrder = z.infer<typeof OpenOrder>
export async function openOrders(tx: Tx, site: string, kind?: 'metrics' | 'related' | 'competitor') {
  const result =
    await tx.execute(sql`SELECT t.id,CASE t.kind WHEN 'supplier_ideas' THEN 'related' ELSE t.kind END AS kind,t.plan,r.id AS run,r.market,r.language
    FROM (SELECT *,${runOf} AS run FROM data.discovery_task) t
    JOIN data.discovery_run r ON r.workspace_id=t.workspace_id AND r.id=t.run
    WHERE t.workspace_id=${site} AND t.kind<>'collect'
      AND (t.state IN ('queued','running') OR (t.kind='fanout' AND t.state='unresolved'))
    ${kind ? sql`AND t.kind=${kind}` : sql`ORDER BY t.accepted_at DESC,t.id LIMIT 100`}`)
  return z.array(OpenOrder).parse(result.rows)
}
// What the organization can still spend. Null for whoever does not see it.
export async function balance(tx: Tx, s: Scope) {
  const result = await tx.execute(
    sql`SELECT (billing.available(${s.org})->>'availableCents')::bigint AS cents`,
  )
  return z.coerce.number().int().nullable().parse(result.rows[0]?.cents)
}
