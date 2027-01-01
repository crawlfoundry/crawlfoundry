import type { PgBoss } from 'pg-boss'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  LabView,
  LabTrial,
  LabRow,
  labInput,
  labOutput,
  type LabInput,
  type LabStart,
  type Share,
} from '@crawlfoundry/contracts/answer-lab'
import type { Scope } from './access.ts'
import { Desk } from './agent-models.ts'
import { StorageError, type Tx } from './connection.ts'
import { check } from './answer-lab-checks.ts'
import { LabDelivery, LabPlan, LabPrepared, json, required, value } from './answer-lab-sources.ts'
import * as jobs from './answer-lab-jobs.ts'

export {
  LabBasis,
  LabCase,
  LabDelivery,
  LabLease,
  LabPage,
  LabPlan,
  LabPrepared,
  LabReceipt,
  LabScore,
  LabWrite,
} from './answer-lab-sources.ts'

const raw = LabRow.extend({
  ...LabView.pick({
    before: true,
    market: true,
    language: true,
    device: true,
    orderId: true,
    model: true,
    searches: true,
    rewrite: true,
    chargedCents: true,
    done: true,
    total: true,
  }).shape,
  numbers: z.array(z.string()),
  repeated: z.strictObject({ word: z.string(), share: z.number() }).nullable(),
  comparison: z.string().nullable(),
  answerCount: z.int().nullable(),
  trials: z.array(LabTrial),
  result: LabPrepared.partial().nullable(),
})
const found: LabView['found'] = {
  state: 'unmeasured',
  measured: 0,
  found: 0,
  answers: { cited: 0, of: 0 },
  searches: [],
  next: 'measure',
}

function wilson(hits: number, runs: number): Share {
  const z = 1.96
  const p = hits / runs
  const scale = 1 + z ** 2 / runs
  const center = (p + z ** 2 / (2 * runs)) / scale
  const margin = (z * Math.sqrt((p * (1 - p)) / runs + z ** 2 / (4 * runs ** 2))) / scale
  return { hits, runs, low: Math.max(0, center - margin), high: Math.min(1, center + margin) }
}
function shares(proof: LabView['proof'], trials: LabTrial[]) {
  const valid = trials.filter((t) => t.reason === null && t.sentences.length)
  if (!valid.length) return []
  const pages = new Map(proof.map((p) => [p.id, p.page]))
  const citations = valid.map(
    (t) => new Set(t.sentences.flatMap((s) => s.passages.map((id) => pages.get(id)))),
  )
  return Array.from(new Set(pages.values()), (page) => ({
    page,
    share: wilson(citations.filter((p) => p.has(page)).length, valid.length),
  }))
}

type Snapshot = z.infer<typeof raw>
function stats(row: Snapshot) {
  const proofs = row.result?.proof ?? []
  const page = proofs.find((p) => p.own)?.page
  const own = new Set(proofs.filter((p) => p.own).map((p) => p.id))
  const sentences = row.trials.flatMap((t) => t.sentences)
  const share = shares(proofs, row.trials).find((s) => s.page === page)?.share
  if (!share || share.runs !== row.answerCount) return null
  return {
    share,
    rate: share.hits / share.runs,
    sentences: {
      own: sentences.filter((s) => s.passages.some((id) => own.has(id))).length,
      all: sentences.length,
    },
  }
}
function compare(before: Snapshot, after: Snapshot): LabView['change'] {
  if (!before.comparison || before.comparison !== after.comparison) return null
  const earlier = stats(before)
  const later = stats(after)
  if (!earlier || !later) return null
  const change = later.rate - earlier.rate
  const low = change - Math.hypot(later.rate - later.share.low, earlier.share.high - earlier.rate)
  const high = change + Math.hypot(later.share.high - later.rate, earlier.rate - earlier.share.low)
  const known = new Set(before.numbers)
  return {
    before: earlier.share,
    after: later.share,
    change,
    low,
    high,
    effect: low > 0 ? 'better' : high < 0 ? 'worse' : 'unclear',
    sentences: { before: earlier.sentences, after: later.sentences },
    newNumbers: after.numbers.filter((n) => !known.has(n)),
    repeated: after.repeated,
    searches: (after.result?.fit ?? []).map(({ search, place }) => ({
      search,
      before: before.result?.fit?.find((s) => s.search === search)?.place ?? null,
      after: place,
    })),
  }
}
const query = (s: Scope, op: string, input: unknown) =>
  sql`data.answer_lab_read(${s.site},${s.org},${json(input)},${op})`
async function read(tx: Tx, s: Scope, key: LabInput['read']): Promise<LabView | null> {
  const row = await value(tx, raw.nullable(), query(s, 'read', labInput.read.parse(key)))
  if (!row) return null
  const before =
    row.before && row.comparison
      ? await value(tx, raw.nullable(), query(s, 'read', { id: row.before }))
      : null
  const { result } = row
  const base = LabView.omit({
    proof: true,
    found: true,
    fit: true,
    gaps: true,
    skipped: true,
    shares: true,
    change: true,
    checks: true,
  })
    .strip()
    .parse(row)
  const proof = result?.proof ?? []
  return LabView.parse({
    ...base,
    found: result?.found ?? found,
    fit: result?.fit ?? [],
    gaps: result?.gaps ?? [],
    proof,
    skipped: result?.skipped ?? [],
    shares: shares(proof, row.trials),
    change: before ? compare(before, row) : null,
    ...(await check(tx, s, {})),
  })
}
async function list(tx: Tx, s: Scope, input: LabInput['list']) {
  const page = await value(
    tx,
    labOutput.list.omit({ checks: true }).nullable(),
    query(s, 'list', labInput.list.parse(input)),
  )
  return { ...required(page), ...(await check(tx, s, {})) }
}
const changed = z.strictObject({ id: z.uuid(), job: LabDelivery.optional() })
async function reopen(tx: Tx, s: Scope, change: z.infer<typeof changed>, queue?: PgBoss) {
  if (change.job && queue) await jobs.enqueue(tx, queue, change.job)
  return required(await read(tx, s, { id: change.id }))
}
async function start(tx: Tx, s: Scope, queue: PgBoss, input: LabStart) {
  const row = await value(
    tx,
    changed,
    sql`data.answer_lab_start(${s.site},${s.org},${json(labInput.start.parse(input))})`,
  )
  return reopen(tx, s, row, queue)
}
const change = (s: Scope, op: 'pick' | 'stop' | 'remove' | 'reconcile', input: unknown) =>
  sql`data.answer_lab_change(${s.site},${s.org},${op},${json(labInput[op].parse(input))})`
async function pick(tx: Tx, s: Scope, input: LabInput['pick']): Promise<LabView | 'lab_not_ready'> {
  const result = await value(tx, changed.or(z.literal('lab_not_ready')), change(s, 'pick', input))
  return typeof result === 'string' ? result : reopen(tx, s, result)
}
async function stop(tx: Tx, s: Scope, input: LabInput['stop']) {
  return reopen(tx, s, await value(tx, changed, change(s, 'stop', input)))
}
function remove(tx: Tx, s: Scope, input: LabInput['remove']) {
  return value(tx, labOutput.remove, change(s, 'remove', input))
}
async function own(tx: Tx, s: Scope, input: LabInput['draft']) {
  const read = query(s, 'own', labInput.draft.parse(input))
  return required(await value(tx, labOutput.draft.nullable(), read))
}
async function draft(tx: Tx, s: Scope, input: LabInput['draft']) {
  const result = labOutput.draft.or(z.literal('lab_text_missing')).nullable()
  return required(await value(tx, result, query(s, 'draft', labInput.draft.parse(input))))
}
function exportAllowed(tx: Tx, s: Scope, key: LabInput['read']) {
  return value(tx, z.boolean().nullable(), query(s, 'export', labInput.read.parse(key))).then(
    (ok) => ok === true,
  )
}
async function suggestion(tx: Tx, s: Scope, input: LabInput['task']) {
  const ref = await value(
    tx,
    z.string().nullable(),
    sql`data.answer_lab_suggestion(${s.site},${s.org},${json(labInput.task.parse(input))})`,
  )
  return ref
}
function models(tx: Tx, s: Scope) {
  return value(tx, Desk.nullable(), sql`jobs.answer_lab_models(${s.site})`)
}
function preview(tx: Tx, s: Scope, key: string, plan?: LabPlan) {
  const details = plan ? json(LabPlan.parse(plan)) : sql`NULL::jsonb`
  return value(
    tx,
    LabPlan.nullable(),
    sql`jobs.answer_lab_buy(${s.site},${s.org},${z.uuid().parse(key)},${details},false)`,
  )
}
async function admit(tx: Tx, s: Scope, queue: PgBoss, key: string, plan: LabPlan) {
  const row = await value(
    tx,
    changed.nullable(),
    sql`jobs.answer_lab_buy(${s.site},${s.org},${z.uuid().parse(key)},${json(LabPlan.parse(plan))},true)`,
  )
  if (!row) throw new StorageError('conflict')
  return reopen(tx, s, row, queue)
}
async function recover(tx: Tx, s: Scope, queue: PgBoss, orderId: string) {
  return reopen(tx, s, await value(tx, changed, change(s, 'reconcile', { orderId })), queue)
}

export const answerLab = {
  ...jobs,
  read,
  list,
  check,
  start,
  pick,
  stop,
  remove,
  draft,
  own,
  suggestion,
  models,
  preview,
  admit,
  recover,
  exportAllowed,
}
