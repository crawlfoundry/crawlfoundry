import { sql } from 'drizzle-orm'
import { check, index, text, uuid } from 'drizzle-orm/pg-core'
import { billing, millis, organization, workspaces } from './tenant-schema.ts'

// Each time-limited approval covers one recipient and one documented use.
// The signed document itself stays outside the application database.
export const supplierContracts = billing
  .table(
    'supplier_contract',
    {
      id: uuid().defaultRandom().primaryKey(),
      epoch: uuid().notNull(),
      mode: text().notNull(),
      organizationId: organization(),
      workspaceId: uuid('workspace_id').references(() => workspaces.id),
      supplier: text().notNull(),
      accountHash: text('account_hash').notNull(),
      channel: text().notNull(),
      product: text().notNull(),
      recipient: uuid().notNull(),
      reference: text().notNull(),
      evidenceHash: text('evidence_hash').notNull(),
      issuedAt: millis('issued_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      revokedAt: millis('revoked_at'),
    },
    (t) => [
      index('supplier_contract_lookup')
        .on(t.epoch, t.organizationId, t.accountHash, t.channel, t.product, t.recipient)
        .where(sql`${t.revokedAt} is null`),
      check(
        'supplier_contract_source',
        sql`${t.supplier}='dataforseo' and ${t.mode} in ('selfhost','cloud','connect-local','connect-cloud') and ${t.accountHash} ~ '^[0-9a-f]{64}$'`,
      ),
      check(
        'supplier_contract_evidence',
        sql`${t.reference} ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,159}$' and ${t.evidenceHash} ~ '^[0-9a-f]{64}$' and ${t.evidenceHash}<>${t.accountHash}`,
      ),
      check(
        'supplier_contract_use',
        sql`${t.channel} in ('api','mcp','report','export','reuse','wallet','connect','app') and ${t.product} ~ '^[a-zA-Z][a-zA-Z0-9._-]{1,63}$' and (${t.workspaceId} is not null or (${t.mode} in ('connect-cloud','connect-local') and ${t.channel} in ('wallet','connect')))`,
      ),
      check(
        'supplier_contract_expiry',
        sql`${t.issuedAt}>0 and ${t.expiresAt}>${t.issuedAt} and ${t.expiresAt}-${t.issuedAt}<=86400000 and (${t.revokedAt} is null or ${t.revokedAt}>=${t.issuedAt})`,
      ),
    ],
  )
  .enableRLS()
