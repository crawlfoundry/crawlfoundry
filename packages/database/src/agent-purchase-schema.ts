import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { app, grants, jobs, millis, organization, workspaces } from './tenant-schema.ts'

// Purchases of programs (ADR 0020, grant_mandates.sql and agent_offers.sql). Every
// table is reached only through definer functions. Times in UTC ms, money in EUR cents.
const grant = () =>
  uuid('grant_id')
    .notNull()
    .references(() => grants.id, { onDelete: 'cascade' })
export const grantMandates = app
  .table(
    'grant_mandate',
    {
      id: uuid().primaryKey().defaultRandom(),
      grantId: grant(),
      organizationId: organization(),
      sites: uuid().array().notNull(),
      groups: text().array().notNull(),
      payer: text().notNull(),
      supply: text().notNull(),
      perPurchaseCents: integer('per_purchase_cents').notNull(),
      perPeriodCents: integer('per_period_cents').notNull(),
      totalCents: integer('total_cents').notNull(),
      startsAt: millis('starts_at').notNull(),
      endsAt: millis('ends_at').notNull(),
      terms: jsonb().notNull(),
      wording: text().notNull(),
      confirmedBy: text('confirmed_by').notNull(),
      pausedAt: millis('paused_at'),
      endedAt: millis('ended_at'),
    },
    (t) => [
      uniqueIndex('grant_mandate_open')
        .on(t.grantId)
        .where(sql`${t.endedAt} is null`),
      index('grant_mandate_history').on(t.grantId, t.startsAt.desc()),
      index('grant_mandate_organization').on(t.organizationId),
      check('grant_mandate_sites', sql`cardinality(${t.sites}) between 1 and 100`),
      check('grant_mandate_groups', sql`cardinality(${t.groups})>0 and ${t.groups}<@app.grant_areas()`),
      check('grant_mandate_payer', sql`${t.payer} in ('wallet','connect','supplier')`),
      check(
        'grant_mandate_cents',
        sql`${t.perPurchaseCents}>=0 and ${t.perPeriodCents}>=0 and ${t.totalCents}>=0`,
      ),
      check('grant_mandate_wording', sql`length(${t.wording}) between 1 and 2000`),
      check(
        'grant_mandate_time',
        sql`${t.endsAt}>=${t.startsAt} and ${t.endsAt}<=${t.startsAt}+31536000000`,
      ),
    ],
  )
  .enableRLS()
export const agentOffers = jobs
  .table(
    'agent_offer',
    {
      id: uuid().primaryKey().defaultRandom(),
      grantId: grant(),
      workspaceId: uuid('workspace_id')
        .$type<WorkspaceId>()
        .notNull()
        .references(() => workspaces.id, { onDelete: 'cascade' }),
      organizationId: uuid('organization_id').notNull(),
      customerId: uuid('customer_id').notNull(),
      epoch: uuid().notNull(),
      stamp: text().notNull(),
      kind: text().notNull(),
      area: text().generatedAlwaysAs(sql`split_part(kind,'.',1)`),
      fingerprint: text().notNull(),
      input: jsonb().notNull(),
      terms: jsonb().notNull(),
      shown: jsonb().notNull(),
      payer: text().notNull(),
      maximumCents: integer('maximum_cents').notNull(),
      supplierUsd: text('supplier_usd'),
      fresh: boolean().notNull(),
      plan: jsonb(),
      createdAt: millis('created_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      state: text().notNull().default('offered'),
      reason: text(),
      number: integer(),
      note: text(),
      askedAt: millis('asked_at'),
      openUntil: millis('open_until'),
      answer: jsonb(),
      decidedBy: text('decided_by'),
      decidedAt: millis('decided_at'),
      acceptedAt: millis('accepted_at'),
      mandateId: uuid('mandate_id').references(() => grantMandates.id, { onDelete: 'cascade' }),
    },
    (t) => [
      uniqueIndex('agent_offer_number')
        .on(t.workspaceId, t.number)
        .where(sql`${t.number} is not null`),
      index('agent_offer_purchases')
        .on(t.grantId, sql`(coalesce(${t.askedAt},${t.acceptedAt})) desc`, t.id)
        .where(sql`${t.state}<>'offered'`),
      index('agent_offer_grant')
        .on(t.grantId, t.createdAt)
        .where(sql`${t.state}='offered'`),
      index('agent_offer_day')
        .on(t.grantId, t.acceptedAt)
        .where(sql`${t.acceptedAt} is not null`),
      index('agent_offer_mandate')
        .on(t.mandateId)
        .where(sql`${t.mandateId} is not null`),
      check('agent_offer_kind', sql`${t.kind} ~ '^[a-z_]{2,40}\\.[a-z][a-z_]{1,39}$'`),
      check('agent_offer_fingerprint', sql`${t.fingerprint} ~ '^[0-9a-f]{64}$'`),
      check(
        'agent_offer_size',
        sql`octet_length(${t.input}::text)<=1048576 and octet_length(${t.terms}::text)<=1048576 and octet_length(${t.shown}::text)<=65536 and octet_length(${t.answer}::text)<=1048576`,
      ),
      check(
        'agent_offer_price',
        sql`${t.payer} in ('wallet','connect','supplier') and ${t.maximumCents}>=0 and ${t.expiresAt}>${t.createdAt} and ${t.expiresAt}<=${t.createdAt}+300000`,
      ),
      check(
        'agent_offer_reason',
        sql`${t.reason} in ('no_budget','ended','paused','payer_changed','not_included','per_purchase','per_period','total','per_day','fresh','schedule')`,
      ),
      check(
        'agent_offer_asked',
        sql`(${t.number} is null)=(${t.askedAt} is null) and (${t.number} is null)=(${t.openUntil} is null) and ${t.number}>0 and length(${t.note}) between 1 and 500`,
      ),
      check(
        'agent_offer_state',
        sql`${t.state} in ('offered','waiting','accepted','declined','withdrawn') and (${t.state}='accepted')=(${t.acceptedAt} is not null) and (${t.state} in ('offered','accepted') or ${t.number} is not null) and (${t.mandateId} is null or ${t.state}='accepted')`,
      ),
    ],
  )
  .enableRLS()
export const agentOrders = jobs
  .table(
    'agent_order',
    {
      source: text().notNull(),
      orderId: uuid('order_id').notNull(),
      offerId: uuid('offer_id')
        .notNull()
        .references(() => agentOffers.id, { onDelete: 'cascade' }),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.source, t.orderId] }),
      index('agent_order_offer').on(t.offerId, t.createdAt),
    ],
  )
  .enableRLS()
