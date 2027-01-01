// The installation side of a lasting Connect link. Every rule about identity
// and limits lives in the functions of connect_link_local.sql.
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { Cents, type OrganizationId } from '@crawlfoundry/contracts/access'
import { ConnectOrders, ConnectOverview } from '@crawlfoundry/contracts/connect-installation'
import type { LinkStatus, LinkUses } from '@crawlfoundry/contracts/connect-link'
import { StorageError, type Database, type Principal, type Tx } from './connection.ts'

type Reader = Pick<Tx, 'execute'>
async function value(tx: Reader, query: SQL): Promise<unknown> {
  return (await tx.execute(sql`SELECT ${query} AS value`)).rows[0]?.value
}
const json = (data: unknown) => sql`${JSON.stringify(data)}::jsonb`

// The application and the supplier worker both run these without a user.
async function system<T>(db: Database, run: (tx: Tx) => Promise<T>) {
  try {
    return await db.entry(run)
  } catch (error) {
    if (error instanceof StorageError && error.code === 'forbidden') return db.process(run)
    throw error
  }
}

const NextKey = z.strictObject({ keyHash: z.string(), publicKey: z.string(), sealed: z.string() })
export type NextKey = z.infer<typeof NextKey>
const Runtime = z.strictObject({
  link: z.uuid(),
  installation: z.uuid(),
  epoch: z.uuid(),
  ended: z.boolean(),
  leaving: z.boolean(),
  sealed: z.string(),
  publicKey: z.string(),
  confirmed: z.boolean(),
  keyAt: z.number(),
  statusAt: z.number().nullable(),
  state: z.string().nullable(),
  next: NextKey.nullable(),
})
export type Runtime = z.infer<typeof Runtime>
export const runtime = (db: Database, link: string | null = null) =>
  system(db, async (tx) =>
    Runtime.nullable().parse(await value(tx, sql`billing.connect_local_runtime(${link}::uuid)`)),
  )
const Balance = z.strictObject({ availableCents: Cents, checkedAt: z.number() })
export const balance = async (tx: Tx, organization: OrganizationId) =>
  Balance.nullable().parse(await value(tx, sql`billing.connect_local_balance(${organization}::uuid)`))
export const storeStatus = (db: Database, link: string, status: LinkStatus) =>
  system(db, (tx) => value(tx, sql`billing.connect_local_status(${link}::uuid,${json(status)})`))
export const storeUses = (db: Database, link: string, { uses }: LinkUses) =>
  system(db, (tx) => value(tx, sql`billing.connect_local_uses(${link}::uuid,${json(uses)})`))
export const left = (db: Database, link: string) =>
  system(db, async (tx) => {
    await value(tx, sql`billing.connect_local_left(${link}::uuid)`)
  })

// Worker only.
export const prepareKey = (db: Database, link: string, next: NextKey) =>
  db.process(
    async (tx) =>
      (await value(tx, sql`billing.connect_local_next(${link}::uuid,${json(next)})`)) === true,
  )
export const rotated = (db: Database, link: string, keyHash: string) =>
  db.process(
    async (tx) =>
      (await value(tx, sql`billing.connect_local_rotated(${link}::uuid,${keyHash})`)) === true,
  )
// AI answers bought through the link. Only the web server asks for them.
const Answers = z.strictObject({
  // False: answers of the models come from Crawl Foundry, own keys rest.
  own: z.boolean(),
  link: z
    .strictObject({
      binding: z.strictObject({
        grantId: z.uuid(),
        version: z.int().positive(),
        priceVersion: z.int().positive(),
        validUntil: z.int().positive(),
      }),
      eurPerUsd: z.string(),
      google: z.boolean(),
      models: z.boolean(),
      installation: z.uuid(),
      epoch: z.uuid(),
      sealed: z.string(),
    })
    .nullable(),
})
export type Answers = z.infer<typeof Answers>
export const answers = (db: Database) =>
  system(db, async (tx) => Answers.nullable().parse(await value(tx, sql`billing.connect_answers()`)))
const AnswerPart = z.strictObject({ operation: z.uuid(), part: z.int().positive() })
const AnswerOpened = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('ok'),
    ...AnswerPart.shape,
    usd: z.string(),
    maximumCents: z.int().positive(),
    priceVersion: z.int().positive(),
  }),
  z.strictObject({ state: z.enum(['limit', 'stale', 'conflict']) }),
])
// Reserves one answer and names its part of the order. A repetition returns the same part.
export const openAnswer = (
  db: Database,
  ref: string,
  seller: 'dataforseo' | 'openrouter',
  maximumCents: number,
  binding: unknown,
) =>
  db.entry(async (tx) => {
    const opened = AnswerOpened.parse(
      await value(
        tx,
        sql`billing.connect_answer_open(${ref}::uuid,${seller},${maximumCents}::integer,${json(binding)})`,
      ),
    )
    if (opened.state !== 'ok') return opened.state
    const { operation, part, usd, maximumCents: agreed, priceVersion } = opened
    return { operation, part, usd, maximumCents: agreed, priceVersion }
  })
export const findAnswer = (db: Database, ref: string) =>
  db.entry(async (tx) =>
    AnswerPart.nullable().parse(await value(tx, sql`billing.connect_answer_find(${ref}::uuid)`)),
  )
export const saveText = (
  db: Database,
  ref: string,
  answer: string | string[] | null,
  reason?: 'model_price',
) =>
  system(db, async (tx) => {
    const saved = await value(
      tx,
      reason && answer === null
        ? sql`jobs.save_connect_price_refusal(${ref}::uuid)`
        : sql`jobs.save_connect_text(${ref}::uuid,${answer === null ? null : JSON.stringify(answer)}::jsonb)`,
    )
    return z.enum(['ready', 'failed']).nullable().parse(saved)
  })
export const settleText = (
  db: Database,
  id: string,
  sale: string | null,
  cents: number,
  state: 'completed' | 'failed' | 'unresolved',
) =>
  system(db, (tx) =>
    value(
      tx,
      sql`jobs.settle_connect_text(${id}::uuid,${sale}::uuid,${cents}::integer,${state === 'completed' ? 'complete' : state})`,
    ),
  )

const Due = z.array(
  z.strictObject({
    id: z.uuid(),
    link: z.uuid(),
    text: z.enum(['brief', 'review', 'saved']).optional(),
    savedQuestion: z.literal(true).optional(),
  }),
)
export const due = (db: Database) =>
  db.process(async (tx) => Due.parse(await value(tx, sql`billing.connect_orders_due()`)))
export const settle = (
  db: Database,
  id: string,
  saleId: string | null,
  chargedCents: number,
  state: 'completed' | 'failed' | 'unresolved',
) =>
  db.process((tx) =>
    value(
      tx,
      sql`billing.connect_order_settle(${id}::uuid,${saleId}::uuid,${chargedCents}::integer,
        ${state === 'completed' ? 'complete' : state})`,
    ),
  )

// The operator. The database checks this again in every function.
export const overview = (db: Database, actor: Principal) =>
  db.read(actor, async (tx) =>
    z
      .object({ mode: z.string() })
      .loose()
      .transform(({ mode, ...rest }) => ({ mode, overview: ConnectOverview.parse(rest) }))
      .parse(await value(tx, sql`billing.connect_local_view()`)),
  )
export const orders = (db: Database, actor: Principal, before: number | null, count: number) =>
  db.read(actor, async (tx) =>
    ConnectOrders.shape.items.parse(
      await value(tx, sql`billing.connect_local_orders(${before}::bigint,${count}::integer)`),
    ),
  )
const Attempt = z.strictObject({
  id: z.uuid(),
  sealed: z.string(),
  url: z.string(),
  expiresAt: z.number(),
})
export const attempt = (db: Database, actor: Principal) =>
  db.write(actor, async (tx) =>
    Attempt.nullable().parse(await value(tx, sql`billing.connect_attempt_read()`)),
  )
export const storeAttempt = (db: Database, actor: Principal, a: z.infer<typeof Attempt>) =>
  db.write(actor, (tx) =>
    value(
      tx,
      sql`billing.connect_attempt_store(${a.id}::uuid,${a.sealed},${a.url},${a.expiresAt}::bigint)`,
    ),
  )
export const dropAttempt = (db: Database, actor: Principal, id: string) =>
  db.write(actor, (tx) => value(tx, sql`billing.connect_attempt_drop(${id}::uuid)`))
export const store = (
  db: Database,
  actor: Principal,
  attemptId: string,
  link: {
    id: string
    installation: string
    keyHash: string
    publicKey: string
    payer: string
    monthlyLimit: number
    dailyLimit: number | null
    origin: string
  },
  sealed: string,
) =>
  db.write(actor, async (tx) => {
    await value(tx, sql`billing.connect_local_store(${json(link)},${sealed})`)
    await value(tx, sql`billing.connect_attempt_drop(${attemptId}::uuid)`)
  })
const Changed = z.enum(['changed', 'same', 'ended', 'invalid', 'conflict'])
export const confirm = (db: Database, actor: Principal, link: string) =>
  db.write(
    actor,
    async (tx) => (await value(tx, sql`billing.connect_local_confirm(${link}::uuid)`)) === true,
  )
export const end = (db: Database, actor: Principal, link: string) =>
  db.write(
    actor,
    async (tx) => (await value(tx, sql`billing.connect_local_end(${link}::uuid)`)) === true,
  )
export const limit = (db: Database, actor: Principal, link: string, cents: number | null) =>
  db.write(actor, async (tx) =>
    Changed.parse(await value(tx, sql`billing.connect_local_cap(${link}::uuid,${cents}::integer)`)),
  )
export const share = (
  db: Database,
  actor: Principal,
  s: { link: string; organizationId: string; cents: number; revision: number },
) =>
  db.write(actor, async (tx) =>
    Changed.parse(
      await value(
        tx,
        sql`billing.connect_share_set(${s.link}::uuid,${s.organizationId}::uuid,${s.cents}::integer,${s.revision}::integer)`,
      ),
    ),
  )
export const source = (
  db: Database,
  actor: Principal,
  s: { area: string; source: string; revision: number },
) =>
  db.write(actor, async (tx) =>
    Changed.parse(
      await value(tx, sql`app.set_supply_source(${s.area},${s.source},${s.revision}::integer)`),
    ),
  )
