import { sql } from 'drizzle-orm'
import { welcomeTables } from './gift-schema.ts'
import {
  uuid,
  text,
  integer,
  boolean,
  jsonb,
  primaryKey,
  unique,
  uniqueIndex,
  index,
  check,
  foreignKey,
} from 'drizzle-orm/pg-core'
import { app, billing, organization, money, millis, organizations, users } from './tenant-schema.ts'

export const wallets = billing
  .table(
    'wallet',
    {
      organizationId: organization().primaryKey(),
      balance: money('balance'),
      reserved: money('reserved'),
      price: money('price'),
      priceVersion: integer('price_version').notNull().default(1),
    },
    (t) => [
      check(
        'wallet_available',
        sql`${t.balance} >= ${t.reserved} and ${t.reserved}>=0 and ${t.price}>=0`,
      ),
    ],
  )
  .enableRLS()

// Every EUR movement is a transfer between two accounts on the same grant.
// The wallet remains the locked materialized balance for the payer.
export const ledgerEvents = billing
  .table(
    'ledger_event',
    {
      id: uuid().primaryKey(),
      organizationId: uuid('organization_id')
        .notNull()
        .references(() => wallets.organizationId),
      kind: text().notNull(),
      tranche: uuid(),
      link: uuid(),
      source: text(),
      sourceId: uuid('source_id'),
      currency: text().notNull().default('EUR'),
      cents: integer().notNull(),
      at: millis('at').notNull(),
      beneficiary: text(),
      expiresAt: millis('expires_at'),
      gross: integer(),
      tax: integer(),
      fee: integer(),
      priceVersion: integer('price_version'),
      taxVersion: text('tax_version'),
      fxVersion: text('fx_version'),
      forced: boolean().notNull().default(false),
    },
    (t) => [
      unique('ledger_event_payer').on(t.organizationId, t.id),
      uniqueIndex('ledger_tranche')
        .on(t.tranche)
        .where(sql`${t.kind} in ('paid','gift','opening')`),
      uniqueIndex('ledger_job')
        .on(t.organizationId, t.source, t.sourceId, t.kind)
        .where(sql`${t.source} is not null`),
      index('ledger_by_person').on(t.beneficiary, t.kind, t.at),
      index('ledger_by_link').on(t.organizationId, t.link),
      foreignKey({
        name: 'ledger_parent',
        columns: [t.organizationId, t.link],
        foreignColumns: [t.organizationId, t.id],
      }),
      check('ledger_event_amount', sql`${t.currency}='EUR' and ${t.cents}>0 and ${t.at}>0`),
      check(
        'ledger_event_kind',
        sql`${t.kind} in ('opening','paid','gift','hold','release','reverse','reinstate','reserve','capture','return','expire','settle')`,
      ),
      check(
        'ledger_event_source',
        sql`(${t.source} is null)=(${t.sourceId} is null) and ${t.source} in ('chat','brief','audit','keyword','connect','market','visibility','agent','discovery','area','local_volume') and (${t.kind} in ('reserve','capture','return'))=(${t.source} is not null)`,
      ),
      check(
        'ledger_event_grant',
        sql`${t.kind} not in ('opening','paid','gift') or (${t.tranche} is not null and ${t.priceVersion} is not null and ${t.priceVersion}>0)`,
      ),
      check(
        'ledger_event_expiry',
        sql`(${t.expiresAt} is null or (${t.kind}='gift' and ${t.expiresAt}>${t.at})) and (${t.kind} not in ('paid','gift') or (${t.beneficiary} is not null and length(trim(${t.beneficiary})) between 1 and 200))`,
      ),
      check(
        'ledger_event_receipt',
        sql`${t.kind}<>'paid' or (num_nonnulls(${t.gross},${t.tax},${t.fee},${t.taxVersion},${t.fxVersion})=5 and ${t.gross}::bigint=${t.cents}::bigint+${t.tax} and ${t.tax}>=0 and ${t.fee}>=0 and length(trim(${t.taxVersion})) between 1 and 100 and length(trim(${t.fxVersion})) between 1 and 100)`,
      ),
    ],
  )
  .enableRLS()
export const ledgerTransfers = billing
  .table(
    'ledger_transfer',
    {
      organizationId: uuid('organization_id').notNull(),
      eventId: uuid('event_id').notNull(),
      grantId: uuid('grant_id').notNull(),
      debit: text().notNull(),
      credit: text().notNull(),
      cents: integer().notNull(),
    },
    (t) => [
      primaryKey({ name: 'ledger_transfer_key', columns: [t.eventId, t.grantId, t.debit, t.credit] }),
      foreignKey({
        name: 'ledger_posting',
        columns: [t.organizationId, t.eventId],
        foreignColumns: [ledgerEvents.organizationId, ledgerEvents.id],
      }),
      foreignKey({
        name: 'ledger_funding',
        columns: [t.organizationId, t.grantId],
        foreignColumns: [ledgerEvents.organizationId, ledgerEvents.id],
      }),
      index('ledger_by_grant').on(t.organizationId, t.grantId),
      check('ledger_transfer_amount', sql`${t.cents}>0 and ${t.debit}<>${t.credit}`),
      check(
        'ledger_transfer_debit',
        sql`${t.debit} in ('source','available','reserved','blocked','reversed','debt','consumed')`,
      ),
      check(
        'ledger_transfer_credit',
        sql`${t.credit} in ('available','reserved','blocked','consumed','reversed','expired','debt')`,
      ),
    ],
  )
  .enableRLS()
// Prices of our own computing (compute_price.sql), one immutable row per version.
// At most one version is active. Without an active version crawls are free, as in
// a self-hosted installation without local billing. Started runs keep their version.
export const computePrices = billing
  .table(
    'compute_price',
    {
      version: integer().primaryKey(),
      // Euro cents per 1,000 checked pages without rendering.
      pagesPer1000: integer('pages_per_1000').notNull(),
      // Euro cents per 1,000 pages rendered in a browser (instead of the page price).
      renderedPer1000: integer('rendered_per_1000').notNull(),
      // Euro cents per 100 URLs measured with Lighthouse.
      lighthousePer100: integer('lighthouse_per_100').notNull(),
      active: boolean().notNull().default(false),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      check(
        'compute_price_rates',
        sql`${t.version}>0 and ${t.pagesPer1000}>0 and ${t.renderedPer1000}>=${t.pagesPer1000}
        and ${t.lighthousePer100}>=0 and ${t.createdAt}>0`,
      ),
      uniqueIndex('compute_price_active')
        .on(t.active)
        .where(sql`${t.active}`),
    ],
  )
  .enableRLS()
export const limits = billing.table(
  'budget',
  {
    id: uuid().primaryKey(),
    kind: text().notNull(),
    subject: text().notNull(),
    unit: text().notNull(),
    period: text().notNull(),
    maximum: integer().notNull(),
    setBy: text('set_by'),
  },
  (t) => [
    check('budget_set_by', sql`${t.setBy} in ('admin','manager')`),
    unique().on(t.kind, t.subject, t.unit, t.period),
    check('budget_unit', sql`${t.unit} in ('cents','jobs','pages')`),
    check('budget_period', sql`${t.period} in ('daily','monthly','lifetime','parallel')`),
    check('budget_nonnegative', sql`${t.maximum}>=0`),
    check(
      'budget_kind',
      sql`${t.kind} in ('installation','person','organization','customer','workspace','host','member','grant','purchase')`,
    ),
  ],
)
export const budgetCeilings = billing
  .table(
    'budget_ceiling',
    {
      organizationId: organization(),
      kind: text().notNull(),
      target: uuid().notNull(),
      ceilingCents: integer('ceiling_cents').notNull(),
      setBy: text('set_by'),
      updatedAt: millis('updated_at').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.organizationId, t.kind, t.target] }),
      check('ceiling_kind', sql`${t.kind} in ('customer','workspace')`),
      check('ceiling_amount', sql`${t.ceilingCents} between 0 and 2147483646`),
    ],
  )
  .enableRLS()
export const budgetDelegates = app
  .table(
    'budget_delegate',
    {
      organizationId: organization(),
      userId: text('user_id').notNull(),
      incarnation: uuid().notNull(),
      workspaceId: uuid('workspace_id').notNull(),
      grantedBy: text('granted_by'),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      primaryKey({
        name: 'budget_delegate_pk',
        columns: [t.organizationId, t.userId, t.incarnation, t.workspaceId],
      }),
    ],
  )
  .enableRLS()

export const counters = billing
  .table(
    'counter',
    {
      budget: uuid()
        .notNull()
        .references(() => limits.id),
      window: text().notNull(),
      reserved: integer().notNull().default(0),
      consumed: integer().notNull().default(0),
    },
    (t) => [
      primaryKey({ columns: [t.budget, t.window] }),
      check('usage_nonnegative', sql`${t.reserved}>=0 and ${t.consumed}>=0`),
    ],
  )
  .enableRLS()

// A checkout is an agreement with a specific merchant. It is not credit.
// The amount, beneficiary and versions come from that agreement, never from
// an event redirect or the browser's choice of organization at return time.
export const checkouts = billing
  .table(
    'checkout',
    {
      id: uuid().primaryKey(),
      organizationId: organization(),
      beneficiary: text().notNull(),
      epoch: uuid().notNull(),
      requestId: uuid('request_id').notNull(),
      provider: text().notNull(),
      mode: text().notNull(),
      account: text().notNull(),
      currency: text().notNull(),
      priceVersion: integer('price_version').notNull(),
      taxVersion: text('tax_version').notNull(),
      net: integer().notNull(),
      // Empty until a selling provider confirms them with the payment.
      tax: integer(),
      gross: integer(),
      createdAt: millis('created_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      paymentId: text('payment_id'),
      paidAt: millis('paid_at'),
      fee: integer(),
      refundedGross: integer('refunded_gross').notNull().default(0),
      refundHold: uuid('refund_hold'),
      refundCents: integer('refund_cents').notNull().default(0),
      dispute: text().notNull().default('none'),
      disputeHold: uuid('dispute_hold'),
      held: integer().notNull().default(0),
      loss: uuid(),
      version: integer().notNull().default(0),
      // billing.payment_account holds sealed keys and is described in SQL only.
      accountId: uuid('account_id'),
      seller: text().notNull().default('operator'),
      session: text(),
      returnedNet: integer('returned_net'),
      disputeRef: text('dispute_ref'),
      refundApprovedAt: millis('refund_approved_at'),
      method: text(),
      businessAt: millis('business_at'),
      returnPath: text('return_path'),
      returnLink: uuid('return_link'),
      providerState: text('provider_state'),
      creditSnapshot: jsonb('credit_snapshot'),
      celebratedAt: millis('celebrated_at'),
    },
    (t) => [
      unique('checkout_session').on(t.accountId, t.session),
      unique('checkout_request').on(t.organizationId, t.beneficiary, t.requestId),
      unique('checkout_payment').on(t.provider, t.mode, t.account, t.paymentId),
      index('checkout_list').on(t.organizationId, t.createdAt, t.id),
      check(
        'checkout_terms',
        sql`${t.currency}='EUR' and ${t.net}>0 and ${t.tax}>=0 and ${t.net}+${t.tax}=${t.gross} and ${t.expiresAt}>${t.createdAt} and ${t.priceVersion}>0`,
      ),
      check(
        'checkout_paid',
        sql`(${t.paymentId} is null)=(${t.paidAt} is null) and (${t.paidAt} is not null or ${t.fee} is null) and ${t.fee} between 0 and ${t.gross}`,
      ),
      check(
        'checkout_refund',
        sql`${t.refundedGross} between 0 and ${t.gross} and ${t.refundCents} between 0 and ${t.net} and (${t.refundHold} is null)=(${t.refundCents}=0)`,
      ),
      check(
        'checkout_dispute',
        sql`${t.dispute} in ('none','open','won','lost') and ${t.held} between 0 and ${t.net} and (${t.disputeHold} is null)=(${t.held}=0)`,
      ),
    ],
  )
  .enableRLS()

// Only the validated, normalized receipt is retained. An event can arrive
// before its payment. Do not mix it into another merchant's event stream.
export const checkoutEvents = billing
  .table(
    'checkout_event',
    {
      id: uuid().primaryKey(),
      provider: text().notNull(),
      mode: text().notNull(),
      account: text().notNull(),
      eventKey: text('event_key').notNull(),
      checkoutId: uuid('checkout_id').notNull(),
      digest: text().notNull(),
      receipt: jsonb().notNull(),
      receivedAt: millis('received_at').notNull(),
      processedAt: millis('processed_at'),
      status: text().notNull(),
      conflictHash: text('conflict_hash'),
    },
    (t) => [
      unique('checkout_delivery').on(t.provider, t.mode, t.account, t.eventKey),
      index('checkout_pending').on(t.checkoutId, t.status, t.receivedAt),
      check(
        'checkout_status',
        sql`${t.status} in ('waiting','applied','ignored','quarantined') and (${t.status}='waiting')=(${t.processedAt} is null)`,
      ),
    ],
  )
  .enableRLS()

export const { welcomeCampaign, welcomeReview, welcomeAttempts, welcomeClaims, welcomeCosts } =
  welcomeTables(billing, organizations.id, ledgerEvents.id, checkouts.id)

// Keep the central login stable across e-mail changes. A reviewed link is
// neither a claim nor an authorization to pay from a Connect wallet.
export const welcomeIdentities = billing
  .table(
    'welcome_identity',
    {
      beneficiary: text()
        .primaryKey()
        .references(() => users.id),
      organizationId: organization(),
      relayOwner: text('relay_owner').notNull().unique(),
      localOwner: text('local_owner').notNull().unique(),
    },
    (t) => [
      check(
        'welcome_owners',
        sql`${t.relayOwner} ~ '^[0-9a-f]{64}$' and ${t.localOwner} ~ '^[0-9a-f]{64}$'`,
      ),
    ],
  )
  .enableRLS()

export const welcomeProofs = billing
  .table(
    'welcome_proof',
    {
      binding: text().primaryKey(),
      evidenceHash: text('evidence_hash').notNull().unique(),
      beneficiary: text()
        .notNull()
        .references(() => welcomeIdentities.beneficiary),
      epoch: uuid().notNull(),
      grantId: uuid('grant_id').notNull(),
      at: millis('at').notNull(),
    },
    (t) => [
      unique().on(t.epoch, t.grantId),
      index('welcome_proofs_by_owner').on(t.beneficiary),
      check(
        'welcome_evidence',
        sql`${t.at} > 0 and ${t.binding} ~ '^[0-9a-f]{64}$' and ${t.evidenceHash} ~ '^[0-9a-f]{64}$'`,
      ),
    ],
  )
  .enableRLS()
