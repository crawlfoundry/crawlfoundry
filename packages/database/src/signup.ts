import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  CodeState,
  Registration,
  type RegistrationSetting,
  SignupRequests,
  SignupResult,
  SignupState,
  SignupStep,
} from '@crawlfoundry/contracts/signup'
import { RegistrationLinks } from '@crawlfoundry/contracts/session'
import type { Database, Tx } from './connection.ts'
import { schedule } from './mail.ts'

async function read<S extends z.ZodType>(tx: Tx, schema: S, query: SQL): Promise<z.output<S>> {
  return schema.parse((await tx.execute(query)).rows[0]?.value)
}
const Failure = z.strictObject({ error: z.enum(['not_found', 'limit_reached', 'conflict']) })

export type AttemptArea =
  | 'origin_ip'
  | 'setup_ip'
  | 'signup_ip'
  | 'reset_ip'
  | 'reset_guess_ip'
  | 'reset_guess'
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
export const codeRequest = (tx: Tx, address: string, network: string | null) =>
  read(tx, z.int().nonnegative(), sql`SELECT app.code_request(${address},${network}) AS value`)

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
export const codeRoute = (tx: Tx) =>
  read(
    tx,
    z.enum(['smtp', 'connect']).nullable(),
    sql`SELECT CASE WHEN app.mail_route('reset') IS NOT NULL AND app.mail_route('address') IS NOT NULL
      THEN app.mail_route('code') END AS value`,
  )
export const resetReady = (tx: Tx) =>
  read(tx, z.boolean(), sql`SELECT app.mail_route('reset') IS NOT NULL AS value`)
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
export async function confirm(tx: Tx, queue: Database['queue'], ticket: string, code: string) {
  const { notice, ...result } = await read(
    tx,
    SignupResult.extend({ email: z.string().optional(), notice: z.unknown().optional() }),
    sql`SELECT app.confirm_signup(${ticket},${code}) AS value`,
  )
  // The job, outbox and account commit together. A full outbox must not deny a signup.
  if (notice) await schedule(tx, queue, notice)
  return result
}
export const requestReset = (tx: Tx, email: string, ticket: string, proof: string) =>
  read(
    tx,
    z.string().nullable(),
    sql`SELECT app.request_reset_code(${email},${ticket},${proof}) AS value`,
  )
export const resetState = (tx: Tx, ticket: string) =>
  read(tx, CodeState, sql`SELECT app.reset_code_state(${ticket}) AS value`)
export const resetByCode = (tx: Tx, email: string, proof: string, replacement: string) =>
  read(
    tx,
    z.enum(['done', 'wrong', 'busy']),
    sql`SELECT app.reset_by_code(${email},${proof},${replacement}) AS value`,
  )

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
