import { AiExtract, PersonalWay } from '@crawlfoundry/contracts/ai-payer'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Lease } from './chat.ts'
import type { Tx } from './connection.ts'

const Status = z.strictObject({
  operator: z.boolean(),
  planId: z.uuid().nullable(),
  model: z.string().nullable(),
  reason: z.enum(['quota', 'daily_limit', 'ineligible', 'reconnect', 'unavailable']).nullable(),
})
export async function status(tx: Tx) {
  const { rows } = await tx.execute(sql`SELECT app.chatgpt_status() AS value`)
  return Status.parse(rows[0]?.value)
}

export async function login(
  tx: Tx,
  op: 'start' | 'pending' | 'finish' | 'cancel' | 'revoking' | 'disconnect',
  value: object = {},
) {
  const { rows } = await tx.execute(
    sql`SELECT app.chatgpt_login(${op},${JSON.stringify(value)}::jsonb) AS value`,
  )
  return rows[0]?.value
}

export async function access(
  tx: Tx,
  lease: Lease | null,
  op: 'request' | 'models' | 'refresh' | 'failure' | 'resume',
  planId: string,
  value: object = {},
) {
  const request = JSON.stringify({ ...value, planId })
  const identity = lease && JSON.stringify(lease)
  const { rows } = await tx.execute(
    sql`SELECT app.chatgpt_access(${op},${request}::jsonb,${identity}::jsonb) AS value`,
  )
  return rows[0]?.value
}

export async function current(tx: Tx, site: string, ref: string) {
  const { rows } = await tx.execute(sql`SELECT jobs.plan_current(${site},${ref}) AS live`)
  return rows[0]?.live === true
}

export async function finish(tx: Tx, site: string, ref: string, result: string, answer?: string | null) {
  await tx.execute(sql`SELECT jobs.finish_plan_text(${site},${ref},${result},${answer ?? null})`)
}

export async function setting(tx: Tx) {
  const { rows } = await tx.execute(sql`SELECT app.ai_setting() AS value`)
  return z
    .strictObject({ way: PersonalWay, reason: z.string().nullable() })
    .nullable()
    .parse(rows[0]?.value)
}

const View = z.strictObject({
  choice: PersonalWay.nullable(),
  preferred: PersonalWay.nullable(),
  operator: z.boolean(),
  canBuy: z.boolean(),
  chat: z.boolean(),
  text: z.boolean(),
  wallet: z.boolean(),
  links: z.array(
    z.strictObject({
      way: PersonalWay,
      planId: z.uuid(),
      model: z.string(),
      reason: z.string().nullable(),
    }),
  ),
})
export type View = z.infer<typeof View>
export async function view(tx: Tx, site: string) {
  const { rows } = await tx.execute(sql`SELECT app.ai_view(${site}) AS value`)
  return View.nullable().parse(rows[0]?.value)
}

export async function extract(tx: Tx) {
  const { rows } = await tx.execute(sql`SELECT app.ai_extract() AS value`)
  return AiExtract.nullable().parse(rows[0]?.value)
}

export async function manage(tx: Tx, op: 'choose' | 'link' | 'unlink', value: object) {
  await tx.execute(sql`SELECT app.ai_manage(${op},${JSON.stringify(value)}::jsonb)`)
}

export async function gemini(tx: Tx, id: string, owner: Lease | { ref: string }, failure?: string) {
  const { rows } = await tx.execute(sql`SELECT app.gemini_access(
    ${id},${JSON.stringify(owner)}::jsonb,${failure ?? null}) AS value`)
  return z.string().nullable().parse(rows[0]?.value)
}

export async function walletText(tx: Tx, ref: string) {
  await tx.execute(sql`SELECT set_config('cf.wallet_text',${ref},true)`)
}
