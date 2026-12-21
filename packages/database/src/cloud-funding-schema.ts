import { sql } from 'drizzle-orm'
import { uuid, text, integer, check, uniqueIndex, foreignKey, index } from 'drizzle-orm/pg-core'
import { billing, millis, organization } from './tenant-schema.ts'
import { ledgerEvents } from './billing-schema.ts'
import { bankEntries } from './bank-schema.ts'

// One active seller agreement for the payer. Its scope is immutable. Revocation
// never deletes the authority under which an old purchase was booked.
export const cloudApprovals = billing
  .table(
    'cloud_approval',
    {
      id: uuid().primaryKey(),
      organizationId: organization(),
      epoch: uuid().notNull(),
      accountId: uuid('account_id').notNull(),
      accountHash: text('account_hash').notNull(),
      priceVersion: integer('price_version').notNull(),
      taxVersion: text('tax_version').notNull(),
      approver: text().notNull(),
      incarnation: uuid().notNull(),
      agreementHash: text('agreement_hash').notNull(),
      legalHash: text('legal_hash').notNull(),
      taxHash: text('tax_hash').notNull(),
      evidenceHash: text('evidence_hash').notNull().unique(),
      issuedAt: millis('issued_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      revokedAt: millis('revoked_at'),
    },
    (t) => [
      uniqueIndex('cloud_approval_active')
        .on(t.organizationId)
        .where(sql`${t.revokedAt} is null`),
      check(
        'cloud_approval_terms',
        sql`${t.priceVersion}>0 and length(trim(${t.taxVersion})) between 1 and 100 and ${t.issuedAt}>0 and ${t.expiresAt}>${t.issuedAt} and (${t.revokedAt} is null or ${t.revokedAt}>=${t.issuedAt})`,
      ),
      check(
        'cloud_approval_evidence',
        sql`${t.accountHash} ~ '^[0-9a-f]{64}$' and ${t.agreementHash} ~ '^[0-9a-f]{64}$' and ${t.legalHash} ~ '^[0-9a-f]{64}$' and ${t.taxHash} ~ '^[0-9a-f]{64}$' and ${t.evidenceHash} ~ '^[0-9a-f]{64}$'`,
      ),
    ],
  )
  .enableRLS()

// A new, explicitly authorized receipt may back a ledger posting exactly once.
// Legacy bank evidence stays unchanged and cannot become spending power later.
export const cloudEntries = billing
  .table(
    'cloud_entry',
    {
      bankId: uuid('bank_id')
        .primaryKey()
        .references(() => bankEntries.id),
      organizationId: organization(),
      approvalId: uuid('approval_id')
        .notNull()
        .references(() => cloudApprovals.id),
      ledgerId: uuid('ledger_id').notNull().unique(),
    },
    (t) => [
      foreignKey({
        name: 'cloud_entry_posting',
        columns: [t.organizationId, t.ledgerId],
        foreignColumns: [ledgerEvents.organizationId, ledgerEvents.id],
      }),
      index('cloud_entry_approval').on(t.approvalId),
    ],
  )
  .enableRLS()
