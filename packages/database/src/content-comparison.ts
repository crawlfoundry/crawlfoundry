import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  Assistant,
  ComparisonJob,
  ComparisonMethod,
  ComparisonPart,
  ComparisonPreview,
  ComparisonReason,
  ComparisonRow,
  ComparisonSearch,
  Own,
  PageKind,
  PageReason,
  PageRole,
  PageState,
  Result,
  comparisonInput,
  comparisonLimits as limits,
  comparisonOutput,
  type ComparisonInput,
  type ComparisonOutput,
} from '@crawlfoundry/contracts/content-comparison'
import { normalize } from '@crawlfoundry/contracts/keywords'
import type { Scope } from './access.ts'
import { StorageError, type Database, type Tx } from './connection.ts'
import { enqueueComparison } from './queue.ts'

type Read = 'list' | 'read'
type Change = 'stop' | 'fill' | 'remove'
async function projection<K extends Read | Change>(
  tx: Tx,
  s: Scope,
  op: K,
  input: ComparisonInput[K],
  exporting = false,
): Promise<ComparisonOutput[K]> {
  const q = JSON.stringify(comparisonInput[op].parse(input))
  const read = op === 'list' || op === 'read'
  const action = exporting ? (op === 'list' ? 'exportList' : 'export') : op
  const { rows } = await tx.execute(
    read
      ? sql`SELECT data.comparison_read(${s.site},${s.org},${action},${q}::jsonb) AS value`
      : sql`SELECT data.comparison_change(${s.site},${s.org},${op},${q}::jsonb) AS value`,
  )
  const value = rows[0]?.value
  if (value == null) throw new StorageError('not_found')
  return comparisonOutput[op].parse(value) as ComparisonOutput[K]
}

export function read<K extends Read>(tx: Tx, s: Scope, op: K, input: ComparisonInput[K]) {
  return projection(tx, s, op, input)
}
// Organization exports visit each authorized website with its own scope.
export function forExport<K extends Read>(tx: Tx, s: Scope, op: K, input: ComparisonInput[K]) {
  return projection(tx, s, op, input, true)
}
export function change<K extends Change>(tx: Tx, s: Scope, op: K, input: ComparisonInput[K]) {
  return projection(tx, s, op, input)
}
export async function taskRef(tx: Tx, s: Scope, id: string, topic: string) {
  const { rows } = await tx.execute(
    sql`SELECT data.comparison_task(${s.site},${s.org},${id},${topic}) AS value`,
  )
  if (!rows[0]?.value) throw new StorageError('not_found')
  return z.string().parse(rows[0].value)
}

const id = z.uuid()
export const ReusableAnswer = z.strictObject({
  provider: Assistant,
  sourceId: id,
  sourceVersion: z.int().nonnegative().nullable(),
  measuredAt: z.int().positive(),
})
export type ReusableAnswer = z.infer<typeof ReusableAnswer>
export async function reusableAnswers(tx: Tx, s: Scope, input: ComparisonSearch) {
  const search = ComparisonSearch.parse(input)
  const q = JSON.stringify({ ...search, phraseKey: normalize(search.phrase) })
  const { rows } = await tx.execute(
    sql`SELECT data.comparison_read(${s.site},${s.org},'reuse',${q}::jsonb) AS value`,
  )
  return z.array(ReusableAnswer).max(limits.assistants).parse(rows[0]?.value)
}

const reference = {
  orderRef: id.nullable(),
  sourceId: id.nullable(),
  sourceVersion: z.int().nonnegative().nullable(),
}
export const AdmissionPart = ComparisonPart.extend({
  ...reference,
  state: z.enum(['stored', 'waiting', 'skipped']),
}).refine(
  (p) =>
    (p.state === 'waiting') === (p.orderRef !== null) &&
    (p.state === 'stored' && p.kind !== 'text') === (p.sourceId !== null) &&
    (p.kind === 'answer') === (p.provider !== null),
)
export type AdmissionPart = z.infer<typeof AdmissionPart>
export const Admission = comparisonInput.start.extend({
  action: ComparisonPreview,
  method: ComparisonMethod,
  parts: z
    .array(AdmissionPart)
    .min(1)
    .max(limits.assistants + 2),
})
export type Admission = z.infer<typeof Admission>
const admitted = z.strictObject({ id, job: ComparisonJob.nullable() })

const terms = z.array(z.string().min(1).max(100)).max(80)
const Selection = z.strictObject({
  hasInventory: z.boolean(),
  candidates: z
    .array(
      z.strictObject({
        url: z.httpUrl().max(2048),
        how: z.enum(['chosen', 'search', 'words']),
        rank: z.int().positive().max(limits.own),
        has: terms,
        lacks: terms,
      }),
    )
    .max(limits.own),
})
export type Selection = z.infer<typeof Selection>

// Call in the purchase transaction after the underlying orders, before commit.
// One part per assistant. A free own-page change uses a skipped text part.
export async function admit(
  tx: Tx,
  s: Scope,
  queue: Database['queue'],
  input: Admission,
  selection?: Selection,
) {
  const q = Admission.parse(input)
  const phraseKey = q.action.action === 'start' ? normalize(q.action.phrase) : null
  const { rows } = await tx.execute(
    sql`SELECT jobs.comparison_admit(${s.site},${s.org},${JSON.stringify({
      ...q,
      phraseKey,
      selection: Selection.optional().parse(selection),
    })}::jsonb) AS value`,
  )
  const accepted = admitted.parse(rows[0]?.value)
  if (accepted.job) await enqueueComparison(tx, queue, accepted.job)
  return { id: accepted.id, created: accepted.job !== null }
}

const index = z.int().nonnegative()
export const PageSeed = z.strictObject({
  url: z.httpUrl().max(4096),
  urlKey: z.string().min(1).max(512),
  host: z.string().min(1).max(253),
  role: PageRole,
  place: z.int().positive().max(limits.results).nullable(),
})
export type PageSeed = z.infer<typeof PageSeed>
const passage = z.strictObject({
  id: z.string(),
  page: z.string(),
  text: z.string().max(150000),
  headings: z.array(z.string()),
  paragraph: index,
  from: index,
  to: index,
})
const content = {
  reason: PageReason.nullable(),
  whole: z.boolean(),
  facts: z
    .strictObject({
      title: z.string().max(500).nullable(),
      headings: z.array(z.string().max(500)).max(100),
      kind: PageKind,
    })
    .nullable(),
  passages: z.array(passage).max(6000).nullable(),
}
export const WorkPage = PageSeed.extend({
  id,
  state: PageState,
  attempts: index.max(limits.attempts),
  leaseUntil: index.nullable(),
  readAt: index.nullable(),
  ...content,
})
export type WorkPage = z.infer<typeof WorkPage>
export const WorkPart = ComparisonPart.extend({
  ...reference,
  // Parse the payload with the source's schema before use.
  measurement: z.strictObject({ at: index, value: z.unknown() }).nullable(),
})
export type WorkPart = z.infer<typeof WorkPart>
export const Work = z.strictObject({
  domain: z.string(),
  origin: z.string().nullable(),
  selection: Selection.nullable(),
  run: ComparisonRow,
  startedAt: index,
  own: Own.nullable(),
  result: Result.nullable(),
  parts: z.array(WorkPart).max(limits.assistants + 2),
  pages: z.array(WorkPage).max(limits.pages),
})
export type Work = z.infer<typeof Work>
const lease = z.strictObject({ id, attempt: z.int().positive().max(limits.attempts) })
const operations = {
  claim: z.strictObject({}),
  release: z.strictObject({}),
  pages: z.strictObject({ pages: z.array(PageSeed).max(limits.pages) }),
  take: z.strictObject({ id }),
  permit: lease,
  save: lease
    .extend({ ...content, state: PageState.extract(['ready', 'waiting', 'failed', 'skipped']) })
    .refine((p) => p.state !== 'waiting' || p.attempt < limits.attempts),
  model: z.strictObject({ operationId: id }),
  part: z.strictObject({
    operationId: id,
    state: z.enum(['ready', 'failed', 'unknown', 'skipped']),
    reason: ComparisonReason.nullable(),
    sourceId: reference.sourceId,
    sourceVersion: reference.sourceVersion,
  }),
  next: z.strictObject({
    state: z.enum(['queued', 'asking', 'reading', 'matching']),
    own: Own.optional(),
    result: Result.optional(),
  }),
  finish: z.strictObject({
    state: z.enum(['ready', 'partial', 'stopped', 'failed']),
    reason: ComparisonReason.nullable(),
    method: ComparisonMethod.optional(),
    result: Result.optional(),
  }),
  fail: z.strictObject({ reason: ComparisonReason }),
}
export type WorkInput = { [K in keyof typeof operations]: z.infer<(typeof operations)[K]> }
const outcomes = {
  claim: Work,
  release: z.boolean(),
  pages: z.boolean(),
  take: z.int().positive().max(limits.attempts),
  permit: z.boolean(),
  save: z.boolean(),
  model: z.boolean(),
  part: z.boolean(),
  next: ComparisonJob,
  finish: z.boolean(),
  fail: z.boolean(),
}
export type WorkOutput = { [K in keyof typeof outcomes]: z.infer<(typeof outcomes)[K]> }

// A stale delivery, lost lease or denied claim returns null.
export function step<K extends keyof WorkInput>(
  db: Database,
  job: ComparisonJob,
  op: K,
  input: WorkInput[K],
  waitSeconds = 0,
): Promise<WorkOutput[K] | null> {
  const j = JSON.stringify(ComparisonJob.parse(job))
  const q = JSON.stringify(operations[op].parse(input))
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT jobs.comparison_work(${j}::jsonb,${op},${q}::jsonb) AS value`,
    )
    const value = rows[0]?.value
    if (value == null) return null
    const parsed = outcomes[op].parse(value) as WorkOutput[K]
    if (op === 'next') await enqueueComparison(tx, db.queue, ComparisonJob.parse(parsed), waitSeconds)
    return parsed
  })
}

export function maintain(db: Database) {
  return db.process(async (tx) => {
    await tx.execute(sql`SELECT jobs.comparison_maintenance()`)
  })
}

const pageRef = z.strictObject({ id, at: z.int().positive() })
export async function savedPage(tx: Tx, s: Scope, search: ComparisonSearch) {
  const { phrase, market, language, location, device } = search
  const since = Date.now() - limits.reuseMs
  const { rows } = await tx.execute(sql`SELECT * FROM (
    SELECT l.id,l.measured_at::float8 AS at FROM data.serp_lookup l
    WHERE l.workspace_id=${s.site} AND l.kind='page' AND l.normalized=${normalize(phrase)}
      AND (l.market,l.language,l.device,l.location)=(${market},${language},${device},${location ?? ''})
      AND l.asked>=10 AND l.measured_at>${since} AND l.value IS NOT NULL
    UNION ALL
    SELECT r.order_id,r.observed_at::float8 FROM data.keyword k JOIN data.keyword_reading r
      ON r.workspace_id=k.workspace_id AND r.keyword_id=k.id AND r.kind='serp' AND r.source='provider'
    WHERE k.workspace_id=${s.site} AND k.normalized=${normalize(phrase)} AND k.engine='google'
      AND (k.market,k.language,k.device,k.location)=(${market},${language},${device},${location ?? ''})
      AND r.observed_at>${since} AND r.order_id IS NOT NULL
      AND ((r.value->>'depth')::int>=10 OR (r.value->>'whole'='true' AND (r.value->>'depth')::int>0))
    ) available ORDER BY at DESC,id LIMIT 1`)
  return pageRef.nullable().parse(rows[0] ?? null)
}
export async function visibility(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(
    sql`SELECT jobs.comparison_visibility(${s.site},${s.org}) AS allowed`,
  )
  return rows[0]?.allowed === true
}

// Like tried, but preserve the enclosing buyer lock and the stored consent.
export async function simulate<T>(tx: Tx, run: () => Promise<T>): Promise<T> {
  const undo = new Error('Comparison preview')
  let result: T
  try {
    await tx.transaction(async () => {
      result = await run()
      throw undo
    })
  } catch (error) {
    if (error !== undo) throw error
  }
  return result!
}

async function consent(tx: Tx, s: Scope, key: string, op: string, payload: object) {
  const { rows } = await tx.execute(sql`SELECT jobs.comparison_consent(
    ${s.site},${s.org},${key},${op},${JSON.stringify(payload)}::jsonb) AS value`)
  const value = rows[0]?.value
  if (value == null) throw new StorageError('not_found')
  return value
}
export async function preview(tx: Tx, s: Scope, key: string, order: object, expiresAt: number) {
  await consent(tx, s, key, 'preview', { order, expiresAt })
}
export async function pending(tx: Tx, s: Scope, run: string) {
  return z.boolean().parse(await consent(tx, s, run, 'pending', {}))
}
export async function takePreview(tx: Tx, s: Scope, key: string, request: string) {
  return z
    .strictObject({ order: z.unknown(), id: id.nullable() })
    .parse(await consent(tx, s, key, 'take', { request }))
}
export function program(tx: Tx, s: Scope, key: string) {
  return consent(tx, s, key, 'program', {})
}
export async function runId(tx: Tx, s: Scope, key: string) {
  return id.parse(await consent(tx, s, key, 'run', {}))
}
export async function bindPurchase(
  tx: Tx,
  s: Scope,
  key: string,
  request: string,
  run: string,
  plan: object | null,
) {
  await consent(tx, s, key, 'bind', { request, run, plan })
}
export async function cancel(tx: Tx, s: Scope, run: string) {
  await tx.execute(sql`SELECT jobs.comparison_cancel(${s.site},${s.org},${run})`)
}

export async function exchange(
  tx: Tx,
  op:
    | 'receipt'
    | 'read'
    | 'queue'
    | 'next'
    | 'send'
    | 'opened'
    | 'save'
    | 'personal'
    | 'finish'
    | 'cleanup'
    | 'current',
  payload: object,
): Promise<unknown> {
  const { rows } = await tx.execute(sql`SELECT jobs.comparison_exchange(
    ${op},${JSON.stringify(payload)}::jsonb) AS value`)
  return rows[0]?.value ?? null
}

export async function recovery(tx: Tx, s: Scope, run: string) {
  return z
    .strictObject({ personal: z.boolean(), answers: id.nullable() })
    .parse(await consent(tx, s, run, 'recovery', {}))
}
