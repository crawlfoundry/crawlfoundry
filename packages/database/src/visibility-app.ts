import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { Prompt } from '@crawlfoundry/contracts/documents'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { appProviders, type AppProvider } from '@crawlfoundry/contracts/visibility'
import type { Scope } from './access.ts'
import type { Database, Tx } from './connection.ts'

// Answers from the apps are ordered by the market worker and arrive later (visibility_app_orders.sql).
const App = z.enum(appProviders)
const Queue = z.enum(['standard', 'priority'])
export type AppQueue = z.infer<typeof Queue>
const question = {
  answer: z.uuid(),
  text: Prompt.shape.text,
  market: Prompt.shape.market,
  language: Prompt.shape.language,
}
const AppQuestion = z.strictObject(question)
export type AppQuestion = z.infer<typeof AppQuestion>
const OrderedQuestion = z.strictObject({ ...question, providerId: z.string().min(1).max(100) })
export type OrderedQuestion = z.infer<typeof OrderedQuestion>

// ---- Server ----
// The account a member agreed to, stored with the approval of the schedule.
export async function saveAccount(tx: Tx, s: Scope, schedule: string, account: string | null) {
  await tx.execute(sql`SELECT jobs.save_visibility_account(${s.site},${schedule},${account})`)
}
export async function accountChanged(tx: Tx, s: Scope, schedule: string, account: string | null) {
  const r = await tx.execute(
    sql`SELECT jobs.visibility_account_changed(${s.site},${schedule},${account}) AS changed`,
  )
  return z.boolean().parse(r.rows[0]?.changed)
}
// The languages of the chosen questions, or of all tracked ones.
export async function languages(tx: Tx, s: Scope, prompts: readonly string[] | null) {
  const r = await tx.execute(sql`SELECT DISTINCT body->>'language' AS language FROM data.document
    WHERE workspace_id=${s.site} AND kind='prompt' AND ${
      prompts ? sql`id=ANY(${sql.param([...prompts])}::uuid[])` : sql`body->>'tracked'='true'`
    }`)
  return z
    .array(z.object({ language: z.string() }))
    .parse(r.rows)
    .map((row) => row.language)
}
export async function expire(tx: Tx) {
  const r = await tx.execute(sql`SELECT jobs.expire_visibility_app() AS id`)
  return z
    .uuid()
    .nullable()
    .parse(r.rows[0]?.id ?? null)
}

// ---- Market worker ----
const Due = z.strictObject({
  run: z.uuid(),
  provider: App,
  dispatch: z.uuid().nullable(),
  queue: Queue,
})
export type AppDue = z.infer<typeof Due>
// accounts: the account in use first, null when there is none, then a resting one.
export function due(db: Database, accounts: readonly (string | null)[]) {
  return db.process(async (tx) => {
    const r = await tx.execute(
      sql`SELECT jobs.visibility_app_due(${sql.param([...accounts])}::text[]) AS value`,
    )
    return z.array(Due).parse(r.rows[0]?.value)
  })
}

// The account cannot buy this app now. Other runs come first for a while.
export function rest(db: Database, { run, provider }: { run: string; provider: AppProvider }) {
  return db.process((tx) => tx.execute(sql`SELECT jobs.visibility_app_rest(${run},${provider})`))
}

export type AppOrderOffer = {
  queue: AppQueue
  profile: string
  model: string
  // The most one question can cost.
  maximumUsd: string
  eurPerUsd: string
  // The operator's price permission, exactly when the operator pays.
  binding?: Record<string, unknown> | undefined
}
const Relay = z.strictObject({
  operation: z.uuid(),
  part: z.int().positive(),
  maximumCents: z.int().positive(),
  usd: DecimalAmount,
  priceVersion: z.int().positive(),
})
export type Relay = z.infer<typeof Relay>

const Order = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('account') }),
  z.strictObject({
    state: z.literal('ok'),
    dispatch: z.uuid(),
    relay: Relay.optional(),
    queue: Queue,
    maximumUsd: DecimalAmount,
    tasks: z.array(AppQuestion).min(1).max(100),
  }),
])
export type AppReceipt = {
  answer: string
  // Accepted with the id and the amount of the supplier, or refused with its code.
  id?: string
  usd?: string
  code?: number
  http?: number
  missing?: string[]
}
type Steps = {
  authorize: undefined
  receipt: { tasks: AppReceipt[] }
  refused: { http: number; code?: number | undefined }
  unclear: undefined
  found: { tasks: { answer: string; id: string }[] }
  wait: undefined
}
const held = (db: Database, call: string, token: string) => ({
  step<K extends keyof Steps>(action: K, ...[payload]: Steps[K] extends undefined ? [] : [Steps[K]]) {
    return db.process(async (tx) => {
      const r = await tx.execute(sql`SELECT jobs.visibility_app_step(
        ${call},${token},${action},${payload ? JSON.stringify(payload) : null}::jsonb) AS ok`)
      return r.rows[0]?.ok === true
    })
  },
})
// 'account': the run was approved for another account. Read the own one again and ask with sure.
export async function order(
  db: Database,
  target: { run: string; provider: AppProvider },
  offer: AppOrderOffer,
  account: string,
  sure = false,
) {
  const token = randomUUID()
  const data = await db.process(async (tx) => {
    const r = await tx.execute(sql`SELECT jobs.visibility_app_order(
      ${target.run},${target.provider},${token},${JSON.stringify(offer)}::jsonb,${account},${sure}) AS value`)
    return Order.nullable().parse(r.rows[0]?.value ?? null)
  })
  if (!data) return null
  if (data.state === 'account') return data.state
  return { ...data, ...held(db, data.dispatch, token) }
}

const Claim = z.strictObject({
  relay: Relay.optional(),
  original: z.array(AppQuestion).max(100).optional(),
  provider: App,
  queue: Queue,
  account: z.string(),
  sentAt: z.int().positive(),
  tasks: z.array(OrderedQuestion).max(25),
  lost: z.array(z.uuid()).max(100),
})
export type AppAnswer = {
  response?: string
  citations?: string[]
  sources?: string[]
  followUps?: string[]
  receipt: Record<string, unknown>
}
export async function claim(db: Database, call: string, accounts: readonly (string | null)[]) {
  const token = randomUUID()
  const data = await db.process(async (tx) => {
    const r = await tx.execute(
      sql`SELECT jobs.visibility_app_claim(${call},${token},${sql.param([...accounts])}::text[]) AS value`,
    )
    return Claim.nullable().parse(r.rows[0]?.value ?? null)
  })
  if (!data) return null
  return {
    ...data,
    ...held(db, call, token),
    finish(answer: string, result: AppAnswer, issue: 'empty' | 'invalid' | null) {
      return db.process(async (tx) => {
        const r = await tx.execute(sql`SELECT jobs.visibility_app_finish(
          ${call},${token},${answer},${JSON.stringify(result)}::jsonb,${issue}) AS ok`)
        return r.rows[0]?.ok === true
      })
    },
  }
}
