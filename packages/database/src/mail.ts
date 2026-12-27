import { sql } from 'drizzle-orm'
import { fromDrizzle, type PgBoss } from 'pg-boss'
import { z } from 'zod'
import { ConnectMail } from '@crawlfoundry/contracts/connect-link'
import {
  MailJob,
  MailSecurity,
  MailSettings,
  type MailSettingsInput,
  type MailFailure,
  type MailMessage,
} from '@crawlfoundry/contracts/mail'
import type { Database, Principal, Tx } from './connection.ts'
import { mailQueue } from './queue.ts'

const Queued = z
  .union([
    z.strictObject({ id: z.uuid(), created: z.boolean() }),
    z.strictObject({ issue: z.literal('limit_reached') }),
  ])
  .nullable()
export type Queued = z.infer<typeof Queued>

// The outbox row and its delivery commit together. A repeated key adds neither.
export async function schedule(tx: Tx, queue: PgBoss, raw: unknown) {
  const value = Queued.parse(raw ?? null)
  if (value && 'id' in value && value.created) {
    const job = await queue.send(mailQueue, MailJob.parse({ v: 1, id: value.id }), {
      id: value.id,
      db: fromDrizzle(tx, sql),
    })
    if (job !== value.id) throw new Error('Mail delivery was not recorded')
  }
  return value
}
export async function enqueue(tx: Tx, queue: PgBoss, m: MailMessage) {
  const r = await tx.execute(
    m.senderName || m.replyTo
      ? sql`SELECT app.enqueue_mail_from(${m.key},${m.to},${m.subject},${m.text},${m.html ?? null},${
          m.senderName ?? null
        },${m.replyTo ?? null}) AS value`
      : sql`SELECT app.enqueue_mail(${m.key},${m.to},${m.subject},${m.text},${m.html ?? null}) AS value`,
  )
  return schedule(tx, queue, r.rows[0]?.value)
}
export async function enqueueNotice(
  tx: Tx,
  queue: PgBoss,
  key: string,
  template: ConnectMail['template'],
  language: ConnectMail['language'],
  source?: string,
) {
  const result = await tx.execute(
    sql`SELECT app.enqueue_connect_notice(${key},${template},${language},${source ?? null}::uuid) AS value`,
  )
  return schedule(tx, queue, result.rows[0]?.value)
}

export function relayAlert(db: Database, link: string, event: string, title: string, body: string) {
  return db.entry(async (tx) => {
    const result = await tx.execute(
      sql`SELECT billing.connect_mail_alert(${link},${event},${title},${body}) AS value`,
    )
    return schedule(tx, db.queue, result.rows[0]?.value)
  })
}

export function settings(db: Database, actor: Principal) {
  return db.read(actor, async (tx) =>
    MailSettings.parse((await tx.execute(sql`SELECT app.mail_settings() AS value`)).rows[0]?.value),
  )
}
export function setup(db: Database, actor: Principal) {
  return db.read(actor, async (tx) => {
    const row = (
      await tx.execute(sql`SELECT app.mail_settings() AS value,app.mail_checked()::text AS at`)
    ).rows[0]
    return {
      settings: MailSettings.parse(row?.value),
      checkedAt: z.coerce.number().int().positive().nullable().parse(row?.at),
    }
  })
}
export function candidate(db: Database, actor: Principal, s: MailSettingsInput) {
  return db.read(actor, async (tx) => {
    const row = (
      await tx.execute(sql`SELECT app.mail_candidate(${s.version},${s.host},${s.port},
      ${s.security},${s.username}) AS sealed`)
    ).rows[0]
    return z.string().nullable().parse(row?.sealed)
  })
}
export type StoredSettings = {
  version: number
  host: string
  port: number
  security: z.infer<typeof MailSecurity>
  username: string | null
  sealed: string | null
  sender: string
}
export function save(db: Database, actor: Principal, s: StoredSettings) {
  return db.write(actor, async (tx) => {
    const r = await tx.execute(sql`SELECT app.save_mail_settings(${s.version},${s.host},${s.port},
      ${s.security},${s.username},${s.sealed},${s.sender}) AS value`)
    const issue = z.enum(['ok', 'conflict', 'password_required']).parse(r.rows[0]?.value)
    return {
      issue,
      settings: MailSettings.parse(
        (await tx.execute(sql`SELECT app.mail_settings() AS value`)).rows[0]?.value,
      ),
    }
  })
}
export function remove(db: Database, actor: Principal, version: number) {
  return db.write(actor, async (tx) => {
    const r = await tx.execute(sql`SELECT app.remove_mail_settings(${version}) AS value`)
    const issue = z.enum(['ok', 'conflict', 'not_configured']).parse(r.rows[0]?.value)
    return {
      issue,
      settings: MailSettings.parse(
        (await tx.execute(sql`SELECT app.mail_settings() AS value`)).rows[0]?.value,
      ),
    }
  })
}
export function test(db: Database, actor: Principal, subject: string, text: string) {
  return db.write(actor, async (tx, queue) => {
    const r = await tx.execute(sql`SELECT app.queue_mail_test(${subject},${text}) AS value`)
    return schedule(tx, queue, r.rows[0]?.value)
  })
}
export const Claim = z.strictObject({
  id: z.uuid(),
  attempt: z.int().min(1),
  to: z.string(),
  subject: z.string(),
  text: z.string(),
  html: z.string().nullable(),
  senderName: z.string().nullable().optional(),
  replyTo: z.string().nullable().optional(),
  attachment: z
    .strictObject({
      name: z.string().regex(/^[A-Za-z0-9._-]{1,60}$/),
      type: z.literal('application/pdf'),
      content: z.string(),
    })
    .nullable(),
  settings: z.strictObject({
    host: z.string(),
    port: z.int(),
    security: MailSecurity,
    username: z.string().nullable(),
    sealed: z.string().nullable(),
    sender: z.string(),
  }),
})
export type Claim = z.infer<typeof Claim>
const Connected = z.strictObject({ id: z.uuid(), attempt: z.int().positive(), connect: z.literal(true) })
const Dispatch = z.strictObject({ link: z.uuid(), attempt: z.int().positive(), notice: ConnectMail })
const Deferred = z.strictObject({ deferred: z.uuid(), due: z.int().positive() })

// A new delivery has its own queue identity. The relay event stays the outbox ID.
async function reschedule(tx: Tx, queue: PgBoss, raw: unknown) {
  const { deferred: id, due } = Deferred.parse(raw)
  const job = await queue.send(mailQueue, MailJob.parse({ v: 1, id }), {
    id,
    startAfter: new Date(due),
    db: fromDrizzle(tx, sql),
  })
  if (job !== id) throw new Error('Mail delay was not recorded')
  return null
}

export function deferNotice(db: Database, id: string, attempt: number, tomorrow: boolean) {
  return db.process(async (tx) => {
    const row = await tx.execute(
      sql`SELECT app.defer_connect_mail(${id},${attempt},${tomorrow}) AS value`,
    )
    const value = row.rows[0]?.value
    if (value) await reschedule(tx, db.queue, value)
  })
}

export function nextNotice(db: Database) {
  return db.process(async (tx) => {
    const row = await tx.execute(sql`SELECT app.next_connect_mail() AS value`)
    const job = z.union([Dispatch, Deferred]).nullable().parse(row.rows[0]?.value)
    return job && 'deferred' in job ? reschedule(tx, db.queue, job) : job
  })
}
export function noticeResult(db: Database, id: string, attempt: number) {
  return db.process(async (tx) => {
    const row = await tx.execute(sql`SELECT app.connect_mail_result(${id},${attempt}) AS value`)
    return z.enum(['pending', 'retry', 'failed', 'sent']).nullable().parse(row.rows[0]?.value)
  })
}
export function claim(db: Database, id: string) {
  return db.process(async (tx) => {
    const row = await tx.execute(sql`SELECT app.claim_mail(${z.uuid().parse(id)}) AS value`)
    const job = z.union([Claim, Connected, Deferred]).nullable().parse(row.rows[0]?.value)
    return job && 'deferred' in job ? reschedule(tx, db.queue, job) : job
  })
}
export function finish(db: Database, id: string, attempt: number, outcome: 'sent' | MailFailure) {
  return db.process(async (tx) => {
    const r = await tx.execute(sql`SELECT app.finish_mail(${id},${attempt},${outcome}) AS value`)
    return z.enum(['sent', 'failed', 'retry', 'same']).parse(r.rows[0]?.value)
  })
}
// The operator's address and whether mail is set up, for a signed-in person only.
const Support = z.strictObject({ operator: z.string().nullable(), mail: z.boolean() }).nullable()
export async function supportRecipient(tx: Tx) {
  const r = await tx.execute(sql`SELECT app.support_recipient() AS value`)
  return Support.parse(r.rows[0]?.value ?? null) ?? { operator: null, mail: false }
}
export { mailQueue } from './queue.ts'
