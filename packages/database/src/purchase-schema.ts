import { sql } from 'drizzle-orm'
import {
  uuid,
  text,
  integer,
  numeric,
  boolean,
  jsonb,
  primaryKey,
  unique,
  uniqueIndex,
  index,
  check,
  foreignKey,
} from 'drizzle-orm/pg-core'
import { jobs, workspace, organization, organizations, millis, money, billing } from './tenant-schema.ts'
import { counters, computePrices, ledgerEvents, limits } from './billing-schema.ts'
import { operation } from './audit-schema.ts'

// A standing approval is bound to the exact quote, authority and installation.
// Each delivery keeps the consent generation and the UTC slot it consumed.
export const rankCampaigns = jobs
  .table(
    'rank_campaign',
    {
      id: uuid().primaryKey(),
      workspaceId: workspace(),
      organizationId: organization(),
      customerId: uuid('customer_id').notNull(),
      epoch: uuid().notNull(),
      actor: text().notNull(),
      accessStamp: text('access_stamp').notNull(),
      modulesStamp: text('modules_stamp').notNull(),
      title: text().notNull(),
      plan: jsonb().notNull(),
      approvalHash: text('approval_hash').notNull(),
      cadence: text().notNull(),
      firstAt: millis('first_at').notNull(),
      nextAt: millis('next_at'),
      createdAt: millis('created_at').notNull(),
      maximumRuns: integer('maximum_runs').notNull(),
      admitted: integer().notNull().default(0),
      state: text().notNull().default('active'),
      reason: text(),
      version: integer().notNull().default(0),
      consent: uuid().notNull().defaultRandom(),
    },
    (t) => [
      index('rank_campaign_due')
        .on(t.nextAt, t.id)
        .where(sql`${t.nextAt} is not null`),
      index('rank_campaign_site').on(t.workspaceId, t.createdAt.desc(), t.id),
      check(
        'campaign_shape',
        sql`length(btrim(${t.title})) between 1 and 64 and ${t.cadence} in ('daily','weekly','monthly') and ${t.approvalHash} ~ '^[0-9a-f]{64}$' and jsonb_typeof(${t.plan})='object' and octet_length(${t.plan}::text)<=65536 and ${t.plan}#>>'{quote,kind}'='tracking'`,
      ),
      check(
        'campaign_bounds',
        sql`${t.maximumRuns} between 1 and 366 and ${t.admitted} between 0 and ${t.maximumRuns} and ${t.version}>=0 and ${t.firstAt}>0 and ${t.nextAt}>=${t.firstAt}`,
      ),
      check(
        'campaign_state',
        sql`${t.state} in ('active','paused','complete','ended','blocked') and (${t.state}='active')=(${t.nextAt} is not null) and (${t.state}='blocked')=(${t.reason} is not null) and ${t.reason} in ('permission','selection','rates','budget','overlap')`,
      ),
    ],
  )
  .enableRLS()
// The quoted plan contains versioned references and rate evidence only. No
// credential, search text or URLs are copied into the delivery message.
export const keywordOrders = jobs
  .table(
    'keyword_order',
    {
      id: uuid().primaryKey(),
      workspaceId: workspace(),
      organizationId: organization(),
      customerId: uuid('customer_id').notNull(),
      epoch: uuid().notNull(),
      actor: text().notNull(),
      sessionHash: text('session_hash'),
      campaignId: uuid('campaign_id').references(() => rankCampaigns.id),
      automationScheduleId: uuid('automation_schedule_id'),
      campaignConsent: uuid('campaign_consent'),
      scheduledAt: millis('scheduled_at'),
      accessStamp: text('access_stamp').notNull(),
      modulesStamp: text('modules_stamp').notNull(),
      scopeKey: text('scope_key').notNull(),
      plan: jsonb().notNull(),
      state: text().notNull(),
      price: money('price'),
      priceVersion: integer('price_version').notNull(),
      exposure: money('exposure'),
      createdAt: millis('created_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      acceptedAt: millis('accepted_at'),
      generation: integer().notNull().default(0),
      leaseUntil: millis('lease_until'),
      sentAt: millis('sent_at'),
      tags: jsonb(),
      result: jsonb(),
      receipt: jsonb(),
      nextCheckAt: millis('next_check_at'),
      checks: integer().notNull().default(0),
      redeliveryAt: millis('redelivery_at'),
      alerted: boolean().notNull().default(false),
      settledAt: millis('settled_at'),
      charged: integer(),
      delivered: integer().notNull().default(0),
      reducedUrls: boolean('reduced_urls').notNull().default(false),
      // A person stopped the order (paid_cancel.sql). Only delivered parts are charged.
      cancelledAt: millis('cancelled_at'),
      cancelledBy: text('cancelled_by'),
    },
    (t) => [
      unique('campaign_slot').on(t.campaignId, t.scheduledAt),
      check(
        'keyword_consent',
        sql`(${t.sessionHash} is null)=(${t.campaignId} is not null or ${t.automationScheduleId} is not null)
          and (${t.campaignId} is null)=(${t.campaignConsent} is null)
          and (${t.campaignId} is null and ${t.automationScheduleId} is null)=(${t.scheduledAt} is null)
          and not (${t.campaignId} is not null and ${t.automationScheduleId} is not null)`,
      ),
      index('keyword_order_history').on(t.workspaceId, t.createdAt.desc(), t.id),
      index('keyword_order_due')
        .on(t.nextCheckAt)
        .where(sql`${t.settledAt} is null`),
      index('keyword_order_expiry')
        .on(t.expiresAt)
        .where(sql`${t.state}='quoted'`),
      index('keyword_order_risk').on(t.scopeKey, t.acceptedAt),
      index('keyword_order_redelivery')
        .on(t.scopeKey, t.sentAt)
        .where(sql`${t.state}='blocked' or ${t.redeliveryAt} is not null`),
      check(
        'keyword_order_state',
        sql`${t.state} in ('quoted','queued','running','waiting','acceptance_unknown','completed','partial','blocked','failed','unresolved','cancelled')`,
      ),
      check(
        'keyword_order_ranges',
        sql`${t.price}>=0 and ${t.exposure}>0 and ${t.priceVersion}>0 and ${t.charged} between 0 and ${t.price} and ${t.delivered} between 0 and 100 and ${t.generation}>=0 and ${t.checks}>=0 and ${t.expiresAt}>${t.createdAt}`,
      ),
      check(
        'keyword_order_bound',
        sql`${t.scopeKey} ~ '^[0-9a-f]{64}$' and jsonb_typeof(${t.plan})='object' and octet_length(${t.plan}::text)<=65536 and octet_length(${t.receipt}::text)<=262144 and octet_length(${t.result}::text)<=52428800`,
      ),
      check(
        'keyword_order_final',
        sql`(${t.settledAt} is null)=(${t.charged} is null) and (${t.settledAt} is not null)=(${t.state} in ('completed','partial','blocked','failed','unresolved','cancelled')) and (${t.sentAt} is null)=(${t.tags} is null)`,
      ),
      check(
        'keyword_order_cancel',
        sql`(${t.cancelledAt} is null)=(${t.state}<>'cancelled') and (${t.cancelledAt} is null)=(${t.cancelledBy} is null)`,
      ),
    ],
  )
  .enableRLS()

export const keywordAdjustments = jobs
  .table(
    'keyword_adjustment',
    {
      orderId: uuid('order_id')
        .notNull()
        .references(() => keywordOrders.id, { onDelete: 'cascade' }),
      keywordId: uuid('keyword_id').notNull(),
      costUsd: numeric('cost_usd').notNull(),
      checkedAt: millis('checked_at').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.orderId, t.keywordId] }),
      check(
        'keyword_adjustment_cost',
        sql`${t.costUsd}>0 and ${t.costUsd}<1e18 and scale(${t.costUsd})<=18 and ${t.checkedAt}>0`,
      ),
    ],
  )
  .enableRLS()

const keywordOrderId = () =>
  uuid('order_id')
    .notNull()
    .references(() => keywordOrders.id)
export const keywordHolds = billing
  .table(
    'keyword_hold',
    {
      orderId: keywordOrderId(),
      budget: uuid().notNull(),
      window: text().notNull(),
      amount: integer().notNull(),
      settled: boolean().notNull().default(false),
    },
    (t) => [
      primaryKey({ columns: [t.orderId, t.budget] }),
      foreignKey({ columns: [t.budget, t.window], foreignColumns: [counters.budget, counters.window] }),
      check('keyword_hold_sum', sql`${t.amount}>=0`),
    ],
  )
  .enableRLS()

export const marketSeries = jobs
  .table(
    'market_series',
    {
      id: uuid().primaryKey(),
      workspaceId: workspace(),
      organizationId: organization(),
      customerId: uuid('customer_id').notNull(),
      epoch: uuid().notNull(),
      actor: text().notNull(),
      accessStamp: text('access_stamp').notNull(),
      modulesStamp: text('modules_stamp').notNull(),
      sessionHash: text('session_hash').notNull(),
      profile: text().notNull(),
      plan: jsonb().notNull(),
      cadence: text().notNull(),
      slots: millis('slots').array().notNull(),
      nextAt: millis('next_at'),
      createdAt: millis('created_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      state: text().notNull(),
      reason: text(),
      version: integer().notNull().default(0),
      consent: uuid().notNull().defaultRandom(),
      replaceId: uuid('replace_id'),
      replaceVersion: integer('replace_version'),
    },
    (t) => [
      index('market_series_due')
        .on(t.nextAt, t.id)
        .where(sql`${t.nextAt} is not null`),
      index('market_series_site').on(t.workspaceId, t.createdAt.desc(), t.id),
      uniqueIndex('market_series_live')
        .on(t.workspaceId, t.customerId, t.epoch, sql`(${t.plan}->>'key')`)
        .where(sql`${t.state} in ('active','paused','blocked')`),
      check(
        'market_series_shape',
        sql`${t.cadence} in ('weekly','monthly') and cardinality(${t.slots}) between 2 and 12 and ${t.slots}[1]>=${t.createdAt} and ${t.expiresAt}>${t.createdAt} and ${t.version}>=0 and (${t.replaceId} is null)=(${t.replaceVersion} is null) and octet_length(${t.plan}::text)<=8192 and (${t.plan}#>>'{selection,kind}'='domainSnapshot' and ${t.plan}->'refresh'='true'::jsonb) is true`,
      ),
      check(
        'market_series_state',
        sql`${t.state} in ('quoted','active','paused','complete','ended','blocked') and (${t.state}='active')=(${t.nextAt} is not null) and ${t.nextAt}=any(${t.slots}) and (${t.state}='blocked')=(${t.reason} is not null) and ${t.reason} in ('permission','rates','budget','overlap')`,
      ),
    ],
  )
  .enableRLS()

export const marketOrders = jobs
  .table(
    'market_order',
    {
      id: uuid().primaryKey(),
      workspaceId: workspace(),
      organizationId: organization(),
      customerId: uuid('customer_id').notNull(),
      epoch: uuid().notNull(),
      actor: text().notNull(),
      sessionHash: text('session_hash').notNull(),
      accessStamp: text('access_stamp').notNull(),
      modulesStamp: text('modules_stamp').notNull(),
      scopeKey: text('scope_key').notNull(),
      purchaseKey: text('purchase_key').notNull(),
      plan: jsonb().notNull(),
      kind: text().notNull(),
      state: text().notNull(),
      price: money('price'),
      priceVersion: integer('price_version').notNull(),
      createdAt: millis('created_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      acceptedAt: millis('accepted_at'),
      sentAt: millis('sent_at'),
      settledAt: millis('settled_at'),
      nextCheckAt: millis('next_check_at'),
      generation: integer().notNull().default(0),
      leaseUntil: millis('lease_until'),
      charged: integer(),
      documentId: uuid('document_id'),
      receipt: jsonb(),
      seriesId: uuid('series_id').references(() => marketSeries.id),
      scheduledAt: millis('scheduled_at'),
      // A person stopped the order (paid_cancel.sql). Nothing was stored, so nothing is charged.
      cancelledAt: millis('cancelled_at'),
      cancelledBy: text('cancelled_by'),
    },
    (t) => [
      uniqueIndex('market_series_slot').on(t.seriesId, t.scheduledAt),
      check('market_series_binding', sql`(${t.seriesId} is null)=(${t.scheduledAt} is null)`),
      index('market_history').on(t.workspaceId, t.purchaseKey, t.createdAt.desc()),
      index('market_due')
        .on(t.nextCheckAt)
        .where(sql`${t.settledAt} is null and ${t.acceptedAt} is not null`),
      uniqueIndex('market_active')
        .on(t.workspaceId, t.customerId, t.purchaseKey)
        // A settled order without an answer blocks nothing (jobs.market_blocks).
        .where(sql`${t.state} in ('queued','checking')`),
      check(
        'market_phase',
        sql`${t.kind} in ('domainSnapshot','marketLinks') and ${t.state} in ('quoted','queued','checking','complete','failed','unresolved','cancelled') and (${t.acceptedAt} is null)=(${t.state}='quoted')`,
      ),
      check(
        'market_range',
        sql`${t.price} between 1 and 1000000 and ${t.priceVersion}>0 and ${t.expiresAt}>${t.createdAt} and ${t.charged} between 0 and ${t.price} and ${t.generation}>=0`,
      ),
      check(
        'market_final',
        sql`(${t.settledAt} is null)=(${t.charged} is null) and (${t.settledAt} is not null)=(${t.state} in ('complete','failed','unresolved','cancelled')) and (${t.documentId} is not null)=(${t.state}='complete')`,
      ),
      check(
        'market_cancel',
        sql`(${t.cancelledAt} is null)=(${t.state}<>'cancelled') and (${t.cancelledAt} is null)=(${t.cancelledBy} is null)`,
      ),
      // A receipt can retain verified counts independently of the link document.
      check(
        'market_backlink_rows',
        sql`not (${t.receipt} ? 'backlinkRows') or (
          ${t.kind}='marketLinks' and ${t.state} in ('complete','failed') and ${t.sentAt} is not null
          and ${t.plan} ? 'pricing' and not (${t.plan} ? 'report') and ${t.plan}->'simulated'='false'::jsonb
          and jsonb_typeof(${t.receipt}->'backlinkRows')='object') is true`,
      ),
      check(
        'market_plan',
        sql`${t.scopeKey} ~ '^[0-9a-f]{64}$' and ${t.purchaseKey} ~ '^[0-9a-f]{64}$' and jsonb_typeof(${t.plan})='object' and octet_length(${t.plan}::text)<=8192 and octet_length(${t.receipt}::text)<=4096`,
      ),
    ],
  )
  .enableRLS()
export const marketHolds = billing
  .table(
    'market_hold',
    {
      orderId: uuid('order_id')
        .notNull()
        .references(() => marketOrders.id),
      budget: uuid().notNull(),
      window: text().notNull(),
      amount: integer().notNull(),
      settled: boolean().notNull().default(false),
    },
    (t) => [
      primaryKey({ columns: [t.orderId, t.budget] }),
      foreignKey({ columns: [t.budget, t.window], foreignColumns: [counters.budget, counters.window] }),
      check('market_hold_sum', sql`${t.amount}>=0`),
    ],
  )
  .enableRLS()
export const keywordJournal = billing
  .table(
    'keyword_journal',
    {
      orderId: keywordOrderId(),
      entry: text().notNull(),
      amount: integer().notNull(),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.orderId, t.entry] }),
      check('keyword_booking', sql`${t.entry} in ('reserve','capture','release') and ${t.amount}>=0`),
      index('keyword_booking_time').on(t.createdAt.desc(), t.orderId),
    ],
  )
  .enableRLS()
// The relay and its client keep their own copy of an explicit approval.
// Only a public key fingerprint crosses into either database.
export const connectGrants = billing
  .table(
    'connect_grant',
    {
      id: uuid().primaryKey(),
      mailOrigin: text('mail_origin'),
      mailCheckedAt: millis('mail_checked_at'),
      mailVerifiedAt: millis('mail_verified_at'),
      mailProof: text('mail_proof'),
      mailProbe: text('mail_probe'),
      agreementId: uuid('agreement_id'),
      accountHash: text('account_hash'),
      agreementUntil: millis('agreement_until'),
      side: text().notNull(),
      organizationId: organization(),
      approver: text().notNull(),
      incarnation: uuid().notNull(),
      epoch: uuid().notNull(),
      installation: uuid().notNull(),
      keyHash: text('key_hash').notNull(),
      priceVersion: integer('price_version').notNull(),
      dailyLimit: integer('daily_limit').notNull(),
      issuedAt: millis('issued_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      redeemedAt: millis('redeemed_at'),
      revokedAt: millis('revoked_at'),
      // Only a new live relay redemption proves all three decimal strings.
      eurPerUsd: text('eur_per_usd'),
      metricsBase: text('metrics_base'),
      metricsEach: text('metrics_each'),
    },
    (t) => [
      check('connect_side', sql`${t.side} in ('cloud','local')`),
      check(
        'connect_tariff',
        sql`num_nonnulls(${t.eurPerUsd},${t.metricsBase},${t.metricsEach})=0 or
          (${t.side}='cloud' and ${t.priceVersion}>1 and ${t.redeemedAt} is not null
           and ${t.agreementId} is not null and ${t.agreementUntil} is not null and ${t.accountHash} is not null
           and ${t.eurPerUsd} ~ '^(0|[1-9][0-9]{0,3})([.][0-9]{1,18})?$' and ${t.eurPerUsd} ~ '[1-9]'
           and ${t.metricsBase} ~ '^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
           and ${t.metricsEach} ~ '^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$') is true`,
      ),
      check('connect_key', sql`${t.keyHash} ~ '^[0-9a-f]{64}$'`),
      check(
        'connect_limits',
        sql`${t.priceVersion}>0 and ${t.dailyLimit}>0 and ${t.issuedAt}>0 and ${t.expiresAt}>${t.issuedAt}`,
      ),
      index('connect_payer').on(t.organizationId, t.side, t.issuedAt),
    ],
  )
  .enableRLS()

export const connectMail = billing
  .table(
    'connect_mail',
    {
      grantId: uuid('grant_id')
        .notNull()
        .references(() => connectGrants.id, { onDelete: 'cascade' }),
      eventId: uuid('event_id').notNull(),
      approver: text().notNull(),
      attempts: integer().notNull(),
      template: integer().notNull(),
      language: text().notNull(),
      state: text().notNull(),
      providerId: text('provider_id'),
      addressHash: text('address_hash'),
      unsubscribeHash: text('unsubscribe_hash').notNull(),
      createdAt: millis('created_at').notNull(),
      finishedAt: millis('finished_at'),
      stoppedAt: millis('stopped_at'),
    },
    (t) => [
      primaryKey({ columns: [t.grantId, t.eventId] }),
      check('connect_mail_template', sql`${t.template} between 1 and 5`),
      check('connect_mail_language', sql`${t.language} in ('de','en')`),
      check('connect_mail_state', sql`${t.state} in ('sending','sent','failed','retry','exhausted')`),
      index('connect_mail_day').on(t.createdAt),
      index('connect_mail_unsubscribe').on(t.unsubscribeHash),
    ],
  )
  .enableRLS()

// The operator grants a local organization a spending ceiling. This is
// neither a second wallet nor a new remote payer or signing identity.
export const connectAllocations = billing
  .table(
    'connect_allocation',
    {
      grantId: uuid('grant_id')
        .notNull()
        .references(() => connectGrants.id),
      organizationId: organization(),
      incarnation: uuid().notNull(),
      dailyLimit: integer('daily_limit').notNull(),
      approvedAt: millis('approved_at').notNull(),
      revokedAt: millis('revoked_at'),
      revokedBy: text('revoked_by'),
    },
    (t) => [
      primaryKey({ columns: [t.grantId, t.organizationId] }),
      check(
        'connect_allocation_terms',
        sql`${t.dailyLimit} between 1 and 500 and ${t.approvedAt}>0 and (${t.revokedAt} is null)=(${t.revokedBy} is null)`,
      ),
    ],
  )
  .enableRLS()

// Attestation for a reconciled transfer. Amounts live solely on the EUR ledger.
export const connectPayments = billing
  .table(
    'connect_payment',
    {
      eventId: uuid('event_id').primaryKey(),
      organizationId: organization(),
      epoch: uuid().notNull(),
      agreementId: uuid('agreement_id').notNull(),
      accountHash: text('account_hash').notNull(),
      bankReference: text('bank_reference').notNull().unique(),
      evidenceHash: text('evidence_hash').notNull().unique(),
    },
    (t) => [
      foreignKey({
        name: 'connect_payment_event',
        columns: [t.organizationId, t.eventId],
        foreignColumns: [ledgerEvents.organizationId, ledgerEvents.id],
      }),
      check(
        'connect_payment_evidence',
        sql`${t.bankReference} ~ '^[0-9a-f]{64}$' and ${t.evidenceHash} ~ '^[0-9a-f]{64}$' and ${t.accountHash} ~ '^[0-9a-f]{64}$' and ${t.bankReference}<>${t.evidenceHash}`,
      ),
    ],
  )
  .enableRLS()

// Created in connect_links.sql. The link and sale stay on their original ledgers.
export const connectOrders = billing
  .table(
    'connect_order',
    {
      id: uuid().primaryKey(),
      grantId: uuid('grant_id').notNull(),
      organizationId: uuid('organization_id').notNull(),
      source: text().notNull(),
      product: text().notNull(),
      maximum: integer().notNull(),
      charged: integer(),
      state: text().notNull(),
      acceptedAt: millis('accepted_at').notNull(),
      settledAt: millis('settled_at'),
      saleId: uuid('sale_id'),
      textIntent: jsonb('text_intent'),
      usd: numeric(),
      priceVersion: integer('price_version'),
    },
    (t) => [
      foreignKey({
        name: 'connect_order_grant_id_fkey',
        columns: [t.grantId],
        foreignColumns: [connectGrants.id],
      }),
      foreignKey({
        name: 'connect_order_organization_id_fkey',
        columns: [t.organizationId],
        foreignColumns: [organizations.id],
      }),
      unique('connect_order_sale_id_key').on(t.saleId),
      index('connect_order_month').on(t.organizationId, t.acceptedAt),
      check(
        'connect_order_source_check',
        sql`${t.source} in ('keyword','market','discovery','visibility','area','agent','text','check','local_volume','visibility_app')`,
      ),
      check(
        'connect_order_tariff',
        sql`(${t.usd} is null)=(${t.priceVersion} is null) and ${t.usd}>0 and ${t.priceVersion}>0`,
      ),
    ],
  )
  .enableRLS()

// Only the paying server owns this operation and its EUR ledger reference.
export const connectSales = billing
  .table(
    'connect_sale',
    {
      id: uuid().primaryKey(),
      grantId: uuid('grant_id')
        .notNull()
        .references(() => connectGrants.id),
      operationId: uuid('operation_id').notNull(),
      fingerprint: text().notNull(),
      supplierTag: text('supplier_tag'),
      supplierRequest: text('supplier_request'),
      nextReviewAt: millis('next_review_at'),
      charges: jsonb(),
      maximum: integer().notNull(),
      exposure: integer().notNull(),
      sentAt: millis('sent_at').notNull(),
      settledAt: millis('settled_at'),
      charged: integer(),
      state: text().notNull(),
      receipt: jsonb(),
      result: jsonb(),
      // The monthly limit that holds the money of this sale, null without one.
      monthlyBudget: uuid('monthly_budget').references(() => limits.id),
    },
    (t) => [
      unique('connect_request').on(t.grantId, t.operationId),
      uniqueIndex('connect_task_tag')
        .on(t.supplierTag)
        .where(sql`${t.supplierTag} is not null`),
      check(
        'connect_dispatch_evidence',
        sql`(${t.supplierTag} is null and ${t.supplierRequest} is null) or (${t.supplierTag} is not null and ${t.supplierRequest} is not null and ${t.supplierTag} ~ '^[0-9a-f]{64}$' and ${t.supplierRequest} ~ '^[0-9a-f]{64}$')`,
      ),
      index('connect_usage').on(t.grantId, t.sentAt),
      check('connect_fingerprint', sql`${t.fingerprint} ~ '^[0-9a-f]{64}$'`),
      check(
        'connect_amount',
        sql`${t.maximum}>0 and ${t.exposure}>0 and ${t.charged} between 0 and ${t.maximum}`,
      ),
      check(
        'connect_state',
        sql`${t.state} in ('sent','completed','failed','unresolved','denied') and (${t.state}='sent')=(${t.settledAt} is null) and (${t.settledAt} is null)=(${t.charged} is null) and (${t.settledAt} is null)=(${t.receipt} is null) and (${t.state}='completed' or (${t.result} is null and coalesce(${t.charged},0)=0))`,
      ),
    ],
  )
  .enableRLS()

// A local receipt is evidence of the remote charge, never a second payment.
export const connectReceipts = billing
  .table(
    'connect_receipt',
    {
      orderId: keywordOrderId().primaryKey(),
      grantId: uuid('grant_id')
        .notNull()
        .references(() => connectGrants.id),
      saleId: uuid('sale_id').notNull().unique(),
      fingerprint: text().notNull(),
      supplierTask: uuid('supplier_task'),
      costUsd: text('cost_usd'),
      delivered: integer(),
      charged: integer().notNull(),
      settledAt: millis('settled_at').notNull(),
    },
    (t) => [
      check(
        'connect_proof',
        sql`${t.fingerprint} ~ '^[0-9a-f]{64}$' and ${t.charged}>=0 and ${t.settledAt}>0`,
      ),
    ],
  )
  .enableRLS()
export const holds = billing
  .table(
    'hold',
    {
      workspaceId: workspace(),
      operationId: operation(),
      budget: uuid().notNull(),
      window: text().notNull(),
      amount: integer().notNull(),
      settled: boolean().notNull().default(false),
    },
    (t) => [
      primaryKey({ columns: [t.operationId, t.budget] }),
      foreignKey({ columns: [t.budget, t.window], foreignColumns: [counters.budget, counters.window] }),
    ],
  )
  .enableRLS()
// Lighthouse share by measured URLs. Only legacy offers reserve separately.
// Definer functions settle open samples, including a lost handoff at publication.
export const labCharges = billing
  .table(
    'lab_charge',
    {
      workspaceId: workspace(),
      auditId: uuid('audit_id').notNull(),
      operationId: operation(),
      organizationId: uuid('organization_id').notNull(),
      actor: text().notNull(),
      priceVersion: integer('price_version')
        .notNull()
        .references(() => computePrices.version),
      maximumCents: integer('maximum_cents').notNull(),
      createdAt: millis('created_at').notNull(),
      startedAt: millis('started_at'),
      // Sample URLs answered from a measurement younger than 24 hours. Not charged.
      reused: integer(),
      chargedCents: integer('charged_cents'),
      measured: integer(),
      settledAt: millis('settled_at'),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.auditId] }),
      uniqueIndex('lab_charge_operation').on(t.operationId),
      index('lab_charge_open')
        .on(t.createdAt)
        .where(sql`${t.settledAt} is null`),
      check(
        'lab_charge_amounts',
        sql`${t.maximumCents}>0 and ${t.createdAt}>0
        and (${t.settledAt} is null)=(${t.chargedCents} is null)
        and (${t.chargedCents} is null)=(${t.measured} is null)
        and (${t.chargedCents} is null or (${t.chargedCents} between 0 and ${t.maximumCents} and ${t.measured}>=0))
        and (${t.startedAt} is null)=(${t.reused} is null) and (${t.reused} is null or ${t.reused}>=0)`,
      ),
    ],
  )
  .enableRLS()
export const journal = billing
  .table(
    'journal',
    {
      workspaceId: workspace(),
      operationId: operation(),
      entry: text().notNull(),
      amount: integer().notNull(),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.operationId, t.entry] }),
      check('journal_amount', sql`${t.amount}>=0`),
      check('journal_entry', sql`${t.entry} in ('reserve','capture','release')`),
    ],
  )
  .enableRLS()
