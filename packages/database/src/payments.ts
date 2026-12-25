import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { CheckoutId } from '@crawlfoundry/contracts/checkout'
import {
  PaymentBlock,
  PaymentBoard,
  PaymentMode,
  PaymentProviderKind,
  PaymentStatus,
  PaymentView,
  Seller,
  TransferPrice,
  type PaymentTestOutcome,
} from '@crawlfoundry/contracts/payments'
import { StorageError, type Database, type Tx } from './connection.ts'

async function value(tx: Tx, call: SQL): Promise<unknown> {
  return (await tx.execute(sql`SELECT ${call} AS value`)).rows[0]?.value
}

// ---------- Customer ----------
export async function view(tx: Tx, team: OrganizationId, page: number) {
  return PaymentView.parse(await value(tx, sql`billing.payment_view(${team},${page})`))
}
const Started = z.union([
  z.object({ error: PaymentBlock }),
  z.object({
    id: CheckoutId,
    session: z.string().nullable(),
    taxCents: z.int().nonnegative().nullable(),
    taxVersion: z.string(),
  }),
])
export async function begin(
  tx: Tx,
  team: OrganizationId,
  order: {
    requestId: string
    accountId: string
    netCents: number
    grossCents: number | null
    business: boolean
  },
) {
  return Started.parse(
    await value(
      tx,
      sql`billing.begin_checkout(${team},${order.requestId},${order.netCents},${order.accountId},${order.grossCents},${order.business})`,
    ),
  )
}
export async function bind(tx: Tx, team: OrganizationId, id: string, session: string) {
  return z.boolean().parse(await value(tx, sql`billing.bind_session(${team},${id},${session})`))
}
export async function check(tx: Tx, team: OrganizationId, id: string) {
  return z.boolean().parse(await value(tx, sql`billing.check_checkout(${team},${id})`))
}
const State = PaymentStatus.extend({ paymentId: z.string().nullable(), accountId: z.uuid().nullable() })
export async function status(tx: Tx, team: OrganizationId, id: string) {
  return State.nullable().parse(await value(tx, sql`billing.payment_status(${team},${id})`))
}
const Buyer = z.object({
  email: z.string(),
  profile: z
    .object({
      name: z.string(),
      street: z.string(),
      postal: z.string(),
      city: z.string(),
      country: z.string(),
      vat_id: z.string().nullish(),
    })
    .nullable(),
})
export async function buyer(tx: Tx, team: OrganizationId) {
  return Buyer.parse(await value(tx, sql`billing.payment_buyer(${team})`))
}
export async function requestRefund(
  tx: Tx,
  team: OrganizationId,
  id: string,
  request: { version: number; netCents: number },
) {
  return z
    .enum(['ok', 'conflict', 'unavailable', 'not_found'])
    .parse(
      await value(tx, sql`billing.request_refund(${team},${id},${request.version},${request.netCents})`),
    )
}

// ---------- Operator ----------
export async function board(tx: Tx) {
  const accounts = await value(tx, sql`billing.payment_accounts()`)
  const rest = z.record(z.string(), z.unknown()).parse(await value(tx, sql`billing.operator_payments()`))
  const seller = z.record(z.string(), z.unknown()).parse(await value(tx, sql`billing.seller_settings()`))
  return PaymentBoard.omit({ hookPrefix: true }).parse({ ...rest, ...seller, accounts })
}
export type StoredAccount = {
  id: string
  version: number
  provider: PaymentProviderKind
  mode: PaymentMode
  reference: string
  seller: Seller
  sealed: string | null
  hint: string | null
  hookSealed: string | null
  product: string | null
}
export async function saveAccount(tx: Tx, a: StoredAccount) {
  return z.enum(['ok', 'conflict', 'secret_required']).parse(
    await value(
      tx,
      sql`billing.save_payment_account(${a.id},${a.version},${a.provider},${a.mode},${a.reference},${a.seller},
        ${a.sealed},${a.hint},${a.hookSealed},${a.product})`,
    ),
  )
}
export async function changeAccount(
  tx: Tx,
  id: string,
  version: number,
  action: 'approve' | 'enable' | 'disable' | 'retire' | 'forget',
  note: string | null = null,
) {
  return z
    .enum(['ok', 'conflict', 'not_found', 'not_ready', 'seller_missing', 'in_use'])
    .parse(await value(tx, sql`billing.change_payment_account(${id},${version},${action},${note})`))
}
export async function recordTest(tx: Tx, id: string, version: number, outcome: PaymentTestOutcome) {
  return z
    .boolean()
    .parse(await value(tx, sql`billing.record_payment_test(${id},${version},${outcome})`))
}
export async function approveSales(tx: Tx, note: string | null) {
  await value(tx, sql`billing.approve_sales(${note})`)
}
type Decision = { id: string; version: number; note: string; checked?: boolean | undefined }
export async function decideRefund(tx: Tx, d: Decision & { approve: boolean }) {
  return z
    .enum(['ok', 'conflict', 'unresolved', 'unconfirmed'])
    .parse(
      await value(
        tx,
        sql`billing.decide_refund(${d.id},${d.version},${d.approve},${d.note},${d.checked ?? false})`,
      ),
    )
}
export async function refundByTransfer(tx: Tx, d: Decision & { hash: string }) {
  return z
    .enum(['ok', 'conflict', 'bank_used', 'unresolved', 'unconfirmed'])
    .parse(
      await value(
        tx,
        sql`billing.refund_by_transfer(${d.id},${d.version},${d.hash},${d.note},${d.checked ?? false})`,
      ),
    )
}
const Ordered = z.object({ accountId: z.uuid(), paymentId: z.string(), requestIds: z.array(z.uuid()) })
// What was ordered at the provider for this purchase without a refund to show for it.
export async function orderedRefunds(tx: Tx, id: string) {
  return Ordered.nullable().parse(await value(tx, sql`billing.ordered_refunds(${id})`))
}
export async function recheck(tx: Tx, id: string) {
  await value(tx, sql`billing.recheck_payment(${id})`)
}
export async function transferQuote(tx: Tx, team: OrganizationId, netCents: number) {
  return TransferPrice.parse(await value(tx, sql`billing.transfer_quote(${team},${netCents})`))
}
const Booked = z.union([
  z.object({
    error: z.enum([
      'not_found',
      'conflict',
      'amount',
      'unavailable',
      'seller_missing',
      'business_only',
      'details_missing',
      'blocked',
    ]),
  }),
  z.object({ id: CheckoutId }),
])
export async function bookTransfer(
  tx: Tx,
  team: OrganizationId,
  t: {
    requestId: string
    netCents: number
    grossCents: number
    hash: string
    paidAt: number
    note: string
  },
) {
  return Booked.parse(
    await value(
      tx,
      sql`billing.operator_payment(${team},NULL,${t.requestId},${t.netCents},${t.grossCents},${t.hash},${t.paidAt},${t.note})`,
    ),
  )
}

// ---------- Provider messages and worker ----------
const Runtime = z.array(
  z.strictObject({
    id: z.uuid(),
    provider: PaymentProviderKind,
    mode: PaymentMode,
    reference: z.string(),
    product: z.string().nullable(),
    seller: Seller,
    sealed: z.string(),
    enabled: z.boolean(),
    retired: z.boolean(),
    version: z.int(),
  }),
)
export type RuntimeAccount = z.infer<typeof Runtime>[number]
// Sealed keys, only for the processes that hold the payment key.
export async function runtime(db: Database) {
  const read = async (tx: Tx) => Runtime.parse(await value(tx, sql`billing.payment_runtime()`))
  try {
    return await db.entry(read)
  } catch (error) {
    if (error instanceof StorageError && error.code === 'forbidden') return db.process(read)
    throw error
  }
}
const Hook = z.object({
  id: z.uuid(),
  provider: PaymentProviderKind,
  mode: PaymentMode,
  reference: z.string(),
  secret: z.string(),
})
export function hook(db: Database, address: string) {
  return db.entry(async (tx) =>
    Hook.nullable().parse(await value(tx, sql`billing.payment_hook(${address})`)),
  )
}
export function accept(
  db: Database,
  address: string,
  d: { key: string; kind: string; object: string; digest: string },
) {
  return db.entry(async (tx) =>
    z
      .enum(['stored', 'known', 'conflict'])
      .parse(
        await value(
          tx,
          sql`billing.accept_delivery(${address},${d.key},${d.kind},${d.object},${d.digest})`,
        ),
      ),
  )
}
const Claimed = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  kind: z.string(),
  object: z.string(),
  attempts: z.int().positive(),
  refund: z
    .object({
      id: z.uuid(),
      paymentId: z.string(),
      // 0 once the request has gone. Then its order is only looked for.
      netCents: z.int().nonnegative(),
      grossCents: z.int().nonnegative(),
      others: z.array(z.uuid()).optional(),
    })
    .nullable(),
})
// Read after the commit, so an entry that cannot be read still counts its attempt
// and never blocks the ones behind it.
export async function claim(db: Database) {
  return Claimed.nullable().parse(await db.process((tx) => value(tx, sql`billing.claim_delivery()`)))
}
type Attempt = { id: string; attempts: number }
// The round to order in, or null if nothing may be ordered now.
export function sendRefund(db: Database, { id, attempts }: Attempt) {
  return db.process(async (tx) =>
    z
      .int()
      .nullable()
      .parse(await value(tx, sql`billing.send_refund(${id},${attempts})`)),
  )
}
export function answerRefund(
  db: Database,
  { id, attempts }: Attempt,
  answer: 'found' | 'other' | 'skipped' | 'refused' | 'absent',
) {
  return db.process((tx) => value(tx, sql`billing.answer_refund(${id},${attempts},${answer})`))
}
export type Outcome = 'applied' | 'ignored' | 'quarantined' | 'failed'
export function finish(db: Database, id: string, outcome: Outcome) {
  return db.process((tx) => value(tx, sql`billing.finish_delivery(${id},${outcome})`))
}
export function post(db: Database, account: string, receipt: object, hash: string) {
  return db.process(async (tx) =>
    z
      .enum(['applied', 'ignored', 'waiting', 'quarantined'])
      .parse(
        await value(
          tx,
          sql`billing.receive_payment(${account},${JSON.stringify(receipt)}::jsonb,${hash})`,
        ),
      ),
  )
}
export function scheduleChecks(db: Database) {
  return db.process((tx) => value(tx, sql`billing.schedule_checks()`))
}
export function sweep(db: Database) {
  return db.process((tx) => value(tx, sql`billing.sweep_deliveries()`))
}
