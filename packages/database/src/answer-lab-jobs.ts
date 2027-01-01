import { fromDrizzle, type PgBoss } from 'pg-boss'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { LabReason, LabTrial } from '@crawlfoundry/contracts/answer-lab'
import { StorageError, type Database, type Tx } from './connection.ts'
import { answerLabQueue } from './queue.ts'
import {
  json,
  value,
  LabDelivery,
  LabLease,
  LabPage,
  LabBasis,
  LabCase,
  LabScore,
  LabPrepared,
  LabReceipt,
  LabWrite,
  Skip,
} from './answer-lab-sources.ts'

export async function enqueue(tx: Tx, queue: PgBoss, job: LabDelivery) {
  const sent = await queue.send(answerLabQueue, LabDelivery.parse(job), {
    id: job.id,
    db: fromDrizzle(tx, sql),
  })
  if (sent !== job.id) throw new Error('Lab delivery was not recorded')
}
export function claim(db: Database, job: LabDelivery) {
  return db.process((tx) =>
    value(tx, LabLease.nullable(), sql`jobs.answer_lab_claim(${json(LabDelivery.parse(job))})`),
  )
}
const token = (lease: LabLease) => json(LabLease.parse(lease))
function transaction(db: Database, lease: LabLease) {
  return lease.kind === 'answer' || lease.kind === 'recover' ? db.entry : db.process
}
export function allowed(db: Database, lease: LabLease, dispatch: boolean) {
  return transaction(
    db,
    lease,
  )((tx) => value(tx, z.boolean(), sql`jobs.answer_lab_allow(${token(lease)},${dispatch})`))
}
const work = (lease: LabLease, op: string, arg: unknown) =>
  sql`jobs.answer_lab_work(${token(lease)},${op},${json(arg)})`
export async function basis(db: Database, lease: LabLease) {
  const row = await db.process((tx) => value(tx, LabBasis.nullable(), work(lease, 'basis', {})))
  if (!row) throw new StorageError('forbidden')
  return row
}
async function record(db: Database, lease: LabLease, op: string, arg: unknown) {
  await transaction(db, lease)((tx) => tx.execute(sql`SELECT ${work(lease, op, arg)}`))
}
export function storeText(db: Database, lease: LabLease, page: LabPage) {
  return record(db, lease, 'store', LabPage.parse(page))
}
export function prepared(db: Database, lease: LabLease, rows: LabPrepared) {
  return record(db, lease, 'prepared', LabPrepared.parse(rows))
}
export function cases(db: Database, lease: LabLease) {
  return db.process((tx) =>
    value(tx, z.array(LabCase).max(10), sql`jobs.answer_lab_cases(${token(lease)})`),
  )
}
export function scores(db: Database, lease: LabLease, rows: LabScore[]) {
  return record(db, lease, 'scores', z.array(LabScore).max(10).parse(rows))
}
export function skip(db: Database, lease: LabLease, answer: string, reason: LabReason) {
  return record(db, lease, 'skip', [Skip.parse({ answer, reason })])
}
export function fail(db: Database, lease: LabLease, reason: LabReason) {
  return record(db, lease, 'fail', { reason: LabReason.parse(reason) })
}
export async function finish(db: Database, lease: LabLease, result: LabTrial, receipt: LabReceipt) {
  await db.entry((tx) =>
    tx.execute(sql`SELECT jobs.answer_lab_finish(
    ${token(lease)},${json(LabTrial.parse(result))},${json(LabReceipt.parse(receipt))})`),
  )
}
const pending = z.strictObject({
  lease: LabLease,
  operationId: z.uuid(),
  receiptId: z.string().nullable(),
})
export function receipt(db: Database, orderId: string) {
  return db.entry((tx) =>
    value(tx, pending.nullable(), sql`jobs.answer_lab_receipt(${z.uuid().parse(orderId)})`),
  )
}
export async function sweep(db: Database) {
  await db.entry(async (tx) => {
    const deliveries = await value(tx, z.array(LabDelivery), sql`jobs.answer_lab_tick()`)
    for (const job of deliveries) await enqueue(tx, db.queue, job)
  })
}
const lastSweep = new WeakMap<Database, number>()
export async function nextPart(db: Database) {
  const now = Date.now()
  if (now - (lastSweep.get(db) ?? 0) >= 30000) {
    await sweep(db)
    lastSweep.set(db, now)
  }
  return db.entry((tx) => value(tx, LabWrite.nullable(), sql`jobs.answer_lab_next()`))
}
