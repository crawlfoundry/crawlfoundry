import { sql } from 'drizzle-orm'
import {
  uuid,
  text,
  integer,
  check,
  index,
  foreignKey,
  primaryKey,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { billing, millis, organization } from './tenant-schema.ts'
import { ledgerEvents } from './billing-schema.ts'
import { connectGrants } from './purchase-schema.ts'

// Manually verified EUR movements. Cloud evidence never grants spending power.
// Connect links the same document to the payer's immutable ledger transfer.
export const bankEntries = billing
  .table(
    'bank_entry',
    {
      id: uuid().primaryKey(),
      organizationId: organization(),
      epoch: uuid().notNull(),
      channel: text().notNull(),
      accountHash: text('account_hash').notNull(),
      paymentId: uuid('payment_id').notNull(),
      linked: uuid(),
      kind: text().notNull(),
      basis: text().notNull(),
      ledgerId: uuid('ledger_id').unique(),
      bankReference: text('bank_reference').notNull().unique(),
      evidenceHash: text('evidence_hash').notNull().unique(),
      gross: integer().notNull(),
      net: integer().notNull(),
      tax: integer().notNull(),
      fee: integer().notNull(),
      taxVersion: text('tax_version').notNull(),
      at: millis('at').notNull(),
      actor: text().notNull(),
    },
    (t) => [
      foreignKey({ name: 'bank_entry_original', columns: [t.paymentId], foreignColumns: [t.id] }),
      foreignKey({ name: 'bank_entry_link', columns: [t.linked], foreignColumns: [t.id] }),
      foreignKey({
        name: 'bank_entry_ledger',
        columns: [t.organizationId, t.ledgerId],
        foreignColumns: [ledgerEvents.organizationId, ledgerEvents.id],
      }),
      index('bank_entry_statement').on(t.organizationId, t.channel, t.accountHash, t.at),
      index('bank_entry_payment').on(t.paymentId),
      uniqueIndex('bank_entry_linked_once')
        .on(t.linked)
        .where(sql`${t.linked} is not null`),
      check(
        'bank_entry_scope',
        sql`${t.channel} in ('cloud','connect') and (${t.channel}='connect')=(${t.ledgerId} is not null) and ${t.at}>0`,
      ),
      check(
        'bank_entry_kind',
        sql`${t.kind} in ('payment','hold','release','refund','chargeback','reinstate') and (${t.kind}='payment')=(${t.paymentId}=${t.id}) and ${t.basis} in ('payment','voluntary','mandatory','dispute')`,
      ),
      check(
        'bank_entry_amount',
        sql`${t.net}>0 and ${t.gross}::bigint=${t.net}::bigint+${t.tax} and ${t.tax}>=0 and ${t.fee}>=0 and length(trim(${t.taxVersion})) between 1 and 100`,
      ),
      check(
        'bank_entry_hashes',
        sql`${t.accountHash} ~ '^[0-9a-f]{64}$' and ${t.bankReference} ~ '^[0-9a-f]{64}$' and ${t.evidenceHash} ~ '^[0-9a-f]{64}$' and ${t.bankReference}<>${t.evidenceHash}`,
      ),
    ],
  )
  .enableRLS()

// Retirement and financial approval are separate. A restore carries no
// spending authority until the new pairing has its own matching evidence.
export const connectHandoffs = billing
  .table(
    'connect_handoff',
    {
      organizationId: organization(),
      sourceEpoch: uuid('source_epoch').notNull(),
      targetEpoch: uuid('target_epoch').notNull(),
      retirementId: uuid('retirement_id').notNull(),
      bookHash: text('book_hash').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.organizationId, t.targetEpoch] }),
      uniqueIndex('connect_handoff_once').on(t.organizationId, t.sourceEpoch),
      check(
        'connect_handoff_identity',
        sql`${t.sourceEpoch}<>${t.targetEpoch} and ${t.bookHash}~'^[0-9a-f]{64}$'`,
      ),
    ],
  )
  .enableRLS()

export const connectContinuations = billing
  .table(
    'connect_continuation',
    {
      organizationId: organization(),
      targetEpoch: uuid('target_epoch').notNull(),
      grantId: uuid('grant_id')
        .notNull()
        .references(() => connectGrants.id),
      agreementId: uuid('agreement_id').notNull(),
      accountHash: text('account_hash').notNull(),
      evidenceHash: text('evidence_hash').notNull().unique(),
      statementHash: text('statement_hash').notNull(),
      actor: text().notNull(),
      at: millis('at').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.organizationId, t.targetEpoch] }),
      foreignKey({
        name: 'connect_continuation_handoff',
        columns: [t.organizationId, t.targetEpoch],
        foreignColumns: [connectHandoffs.organizationId, connectHandoffs.targetEpoch],
      }),
      check(
        'connect_continuation_evidence',
        sql`${t.at}>0 and ${t.accountHash}~'^[0-9a-f]{64}$' and ${t.evidenceHash}~'^[0-9a-f]{64}$' and ${t.statementHash}~'^[0-9a-f]{64}$'`,
      ),
    ],
  )
  .enableRLS()
