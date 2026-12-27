import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  Registration,
  type RegistrationSetting,
  SignupRequests,
  SignupResult,
  SignupState,
  SignupStep,
} from '@crawlfoundry/contracts/signup'
import { RegistrationLinks } from '@crawlfoundry/contracts/session'
import type { Database, Tx } from './connection.ts'

async function read<S extends z.ZodType>(tx: Tx, schema: S, query: SQL): Promise<z.output<S>> {
  return schema.parse((await tx.execute(query)).rows[0]?.value)
}
const Failure = z.strictObject({ error: z.enum(['not_found', 'limit_reached', 'conflict']) })

export type AttemptArea =
  | 'setup_ip'
  | 'signup_ip'
  | 'mail_ip'
  | 'mail_minute'
  | 'mail_day'
  | 'code_ip'
  | 'proof'
  | 'login'
  | 'login_ip'
// Each count commits by itself, so a refused request still counts.
export const count = (db: Database, area: AttemptArea, key: string) =>
  db.entry((tx) =>
    read(tx, z.int().nonnegative(), sql`SELECT app.count_attempt(${area},${key}) AS value`),
  )
export const forget = (db: Database, key: string) =>
  db.entry(async (tx) => void (await tx.execute(sql`SELECT app.forget_attempts(${key})`)))

export const registration = (tx: Tx) => read(tx, Registration, sql`SELECT app.registration() AS value`)
export const request = (tx: Tx, email: string, passwordHash: string, ticket: string, code: string) =>
  read(
    tx,
    z.union([z.strictObject({ step: SignupStep, known: z.boolean() }), Failure]),
    sql`SELECT app.request_signup(${email},${passwordHash},${ticket},${code}) AS value`,
  )
export const mailReady = (tx: Tx) => read(tx, z.boolean(), sql`SELECT app.mail_ready() AS value`)
export const invitationWay = (tx: Tx) =>
  read(tx, z.enum(['direct', 'code']), sql`SELECT app.invitation_way() AS value`)
export const invitedAddress = (tx: Tx, invitation: string) =>
  read(tx, z.string().nullable(), sql`SELECT app.invitation_info(${invitation})->>'email' AS value`)
export const requestInvited = (
  tx: Tx,
  { invitation, name, passwordHash }: { invitation: string; name: string; passwordHash: string },
  ticket: string,
  code: string,
) =>
  read(
    tx,
    z.union([z.strictObject({ step: SignupStep, known: z.boolean(), email: z.string() }), Failure]),
    sql`SELECT app.request_invited(${invitation},${name},${passwordHash},${ticket},${code}) AS value`,
  )
export const state = (tx: Tx, ticket: string) =>
  read(tx, SignupState.nullable(), sql`SELECT app.signup_state(${ticket}) AS value`)
export const renew = (tx: Tx, ticket: string, code: string) =>
  read(
    tx,
    z.union([z.strictObject({ email: z.string(), known: z.boolean() }), Failure]),
    sql`SELECT app.renew_signup(${ticket},${code}) AS value`,
  )
export const confirm = (tx: Tx, ticket: string, code: string) =>
  read(
    tx,
    SignupResult.extend({ email: z.string().optional() }),
    sql`SELECT app.confirm_signup(${ticket},${code}) AS value`,
  )
export const requestReset = (tx: Tx, email: string, ticket: string) =>
  read(tx, z.string().nullable(), sql`SELECT app.request_reset(${email},${ticket}) AS value`)

export async function setRegistration(tx: Tx, setting: RegistrationSetting) {
  if ('chosen' in setting) await tx.execute(sql`SELECT app.choose_registration(${setting.chosen})`)
  else await read(tx, Registration, sql`SELECT app.set_registration(${setting.allowed}) AS value`)
}
export const links = (tx: Tx) =>
  read(tx, RegistrationLinks, sql`SELECT app.registration_links() AS value`)
export async function setLinks(tx: Tx, { terms, privacy, imprint }: RegistrationLinks) {
  await tx.execute(
    imprint === undefined
      ? sql`SELECT app.set_registration_links(${terms},${privacy})`
      : sql`SELECT app.set_registration_links(${terms},${privacy},${imprint})`,
  )
}
export const requests = (tx: Tx) =>
  read(tx, SignupRequests.nullable(), sql`SELECT app.signup_requests() AS value`)
export const decide = (tx: Tx, id: string, approve: boolean) =>
  read(
    tx,
    z.union([z.strictObject({ decided: z.literal(true) }), Failure]),
    sql`SELECT app.decide_signup(${id},${approve}) AS value`,
  )
export const sweep = (tx: Tx) => tx.execute(sql`SELECT app.sweep_registration()`)
