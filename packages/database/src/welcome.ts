import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  firstAuditPages,
  WelcomeOffer,
  WelcomeOutcome,
  WelcomeOverview,
  WelcomeState,
  type WelcomeSetting,
} from '@crawlfoundry/contracts/signup'
import { crawlMaximum } from '@crawlfoundry/contracts/audit'
import { ComputeRates } from './admission.ts'
import type { Database, Tx } from './connection.ts'

async function read<S extends z.ZodType>(tx: Tx, schema: S, query: SQL): Promise<z.output<S>> {
  return schema.parse((await tx.execute(query)).rows[0]?.value)
}
// The person's own address. The server turns it into a keyed hash.
export const address = (tx: Tx) =>
  read(tx, z.string().nullable(), sql`SELECT app.personal_account()->>'email' AS value`)
// For the page before the sign-in.
export const offer = (tx: Tx) => read(tx, WelcomeOffer, sql`SELECT billing.welcome_offer() AS value`)
export const start = (tx: Tx, team: string, addressHash: string, risky: boolean) =>
  read(tx, WelcomeOutcome, sql`SELECT billing.start_welcome(${team},${addressHash},${risky}) AS value`)
const StoredState = WelcomeState.omit({ auditCents: true }).extend({ rates: ComputeRates.nullable() })
// A new website measures 10 of its pages, the default of app.lab_pages().
export async function state(tx: Tx, team: string, render: boolean) {
  const row = await read(tx, StoredState.nullable(), sql`SELECT billing.welcome_state(${team}) AS value`)
  if (!row) return null
  const { rates, ...rest } = row
  return { ...rest, auditCents: rates && crawlMaximum(rates, firstAuditPages, render, 10).maximumCents }
}
// The second gift of a payment whose gift could not be booked with it (welcome_live.sql).
export const catchUp = (db: Database) =>
  db.process((tx) => read(tx, z.int(), sql`SELECT billing.catch_up_welcome() AS value`))
export const overview = (tx: Tx) =>
  read(tx, WelcomeOverview.nullable(), sql`SELECT billing.operator_welcome() AS value`)
export const configure = (tx: Tx, s: z.infer<typeof WelcomeSetting>) =>
  read(
    tx,
    z.enum(['done', 'conflict', 'forbidden']),
    sql`SELECT billing.set_welcome(${s.total},${s.daily},${s.monthly},${s.active},${s.addressDays},${s.freeAudit}) AS value`,
  )
export const decide = (tx: Tx, person: string, allowed: boolean, reason: string) =>
  read(
    tx,
    z.enum(['done', 'conflict']),
    sql`SELECT billing.decide_welcome(${person},${allowed},${reason}) AS value`,
  )
