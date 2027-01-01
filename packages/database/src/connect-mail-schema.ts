import { sql } from 'drizzle-orm'
import { bigserial, boolean, check, index, integer, primaryKey, text, uuid } from 'drizzle-orm/pg-core'
import { billing, millis } from './tenant-schema.ts'
import { connectGrants } from './purchase-schema.ts'

const grant = () => uuid('grant_id').references(() => connectGrants.id, { onDelete: 'cascade' })

// The latest decision in this epoch wins. Only a global decision has a daily limit.
export const connectMailControl = billing
  .table(
    'connect_mail_control',
    {
      id: bigserial({ mode: 'number' }).primaryKey(),
      epoch: uuid().notNull(),
      grantId: grant(),
      payerId: uuid('payer_id'),
      enabled: boolean().notNull(),
      daily: integer(),
      changedAt: millis('changed_at').notNull(),
      changedBy: text('changed_by').notNull(),
    },
    (t) => [
      index('connect_mail_decision').on(t.epoch, t.grantId, t.id),
      check(
        'connect_mail_daily',
        sql`num_nonnulls(${t.grantId},${t.payerId},${t.daily}) = 1 and ${t.daily} > 0`,
      ),
    ],
  )
  .enableRLS()

export const connectSend = billing
  .table(
    'connect_send',
    {
      grantId: grant().notNull(),
      eventId: uuid('event_id').notNull(),
      template: text().notNull(),
      addressMac: text('address_mac').notNull(),
      state: text().notNull(),
      reason: text(),
      createdAt: millis('created_at').notNull(),
      finishedAt: millis('finished_at'),
      confirmedAt: millis('confirmed_at'),
      retryMac: text('retry_mac'),
      answeredAt: millis('answered_at'),
      stopScope: text('stop_scope'),
      payerId: uuid('payer_id'),
      rejected: boolean().default(false).notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.grantId, t.eventId] }),
      index('connect_send_day').on(t.createdAt),
      index('connect_send_recipient').on(t.addressMac, t.createdAt),
      check('connect_send_mac', sql`${t.addressMac} ~ '^[0-9a-f]{64}$'`),
      check(
        'connect_send_template',
        sql`${t.template} in ('code','reset','address','known','taken','changed','resetAsked','test','invite','handover','received','alert','digest','alertAsk','confirm','report')`,
      ),
      check(
        'connect_send_state',
        sql`${t.state} in ('sending','sent','refused') and (${t.state} = 'sending') = (${t.finishedAt} is null) and (${t.state} = 'refused') = (${t.reason} is not null)`,
      ),
      check(
        'connect_send_reason',
        sql`${t.reason} in ('blocked','limit','recipient_limit','paused','unavailable')`,
      ),
    ],
  )
  .enableRLS()

// Only an opaque replay key and the original answer survive the delivery record.
export const connectMailReplay = billing
  .table('connect_mail_replay', {
    fingerprint: text().primaryKey(),
    grantId: grant().notNull(),
    reason: text(),
  })
  .enableRLS()

export const mailBlock = billing
  .table(
    'mail_block',
    {
      addressMac: text('address_mac').primaryKey(),
      reason: text().notNull(),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      check('mail_block_mac', sql`${t.addressMac} ~ '^[0-9a-f]{64}$'`),
      check('mail_block_reason', sql`${t.reason} in ('recipient','bounced','complained','suppressed')`),
    ],
  )
  .enableRLS()

export const connectMailHook = billing
  .table('connect_mail_hook', {
    fingerprint: text().primaryKey(),
    dispatch: text(),
    issue: text(),
    createdAt: millis('created_at').notNull(),
  })
  .enableRLS()

// One removal key per subscription, independent of delivery and consent retention.
export const mailRemoval = billing
  .table('mail_removal', {
    scope: text().primaryKey(),
    id: uuid().defaultRandom().notNull().unique(),
    addressMac: text('address_mac').notNull(),
    reportLink: uuid('report_link'),
    payerId: uuid('payer_id'),
    recipientMac: text('recipient_mac'),
    domain: text(),
    origin: text(),
  })
  .enableRLS()

export const reportConsent = billing
  .table(
    'report_consent',
    {
      scope: text().primaryKey(),
      grantId: grant(),
      reportLink: uuid('report_link'),
      payerId: uuid('payer_id'),
      teamMac: text('team_mac').notNull(),
      recipientMac: text('recipient_mac').notNull(),
      addressMac: text('address_mac').notNull(),
      question: uuid().notNull(),
      askedAt: millis('asked_at').notNull(),
      accepted: boolean(),
    },
    (t) => [
      index('report_team').on(t.teamMac, t.askedAt),
      index('report_question').on(t.addressMac, t.askedAt),
    ],
  )
  .enableRLS()
