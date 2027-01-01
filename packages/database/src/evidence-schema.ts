import { sql } from 'drizzle-orm'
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
import type { AuditId, PackageId } from '@crawlfoundry/contracts/access'
import type { ProofValue, Outcome } from '@crawlfoundry/contracts/evidence'
import { data, workspace, millis } from './tenant-schema.ts'
import { transferredAudits, results } from './audit-schema.ts'
import { keywords, documents } from './measurement-schema.ts'

export const packages = data
  .table(
    'work_package',
    {
      workspaceId: workspace(),
      id: uuid().$type<PackageId>().notNull().defaultRandom(),
      // The evidence snapshot can expire before a customer reassignment.
      receivedAuditId: uuid('received_audit_id').$type<AuditId>(),
      createdAt: millis('created_at').notNull(),
      creator: text().notNull(),
      fingerprint: text().notNull(),
      findingKey: text('finding_key'),
      assignee: uuid(),
      approvedBy: uuid('approved_by'),
      approvedAt: millis('approved_at'),
      decision: text().$type<'applied' | 'declined'>(),
      decidedAt: millis('decided_at'),
      decidedBy: text('decided_by'),
      priority: text().$type<'high' | 'normal' | 'low'>().notNull().default('normal'),
      // The version of the brief a person confirmed last (task_orders.sql).
      confirmedBrief: integer('confirmed_brief'),
      assignmentChangedAt: millis('assignment_changed_at'),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.id] }),
      unique().on(t.workspaceId, t.fingerprint),
      check('work_priority', sql`${t.priority} in ('high','normal','low')`),
      check('work_confirmed', sql`${t.confirmedBrief}>0`),
      foreignKey({
        name: 'work_receipt',
        columns: [t.workspaceId, t.receivedAuditId],
        foreignColumns: [transferredAudits.workspaceId, transferredAudits.auditId],
      }).onDelete('cascade'),
      check(
        'work_approval',
        sql`(${t.approvedBy} is null)=(${t.approvedAt} is null) and (${t.approvedAt} is null or ${t.assignee} is not null)`,
      ),
      check(
        'work_decision',
        sql`${t.decision} in ('applied','declined') and ${t.decidedAt} is not null and ${t.decidedBy} is not null or ${t.decision} is null and ${t.decidedAt} is null and ${t.decidedBy} is null`,
      ),
    ],
  )
  .enableRLS()
export const evidence = data
  .table(
    'evidence',
    {
      id: uuid().notNull().defaultRandom().primaryKey(),
      workspaceId: workspace(),
      packageId: uuid('package_id').$type<PackageId>().notNull(),
      auditId: uuid('audit_id').$type<AuditId>(),
      checkedAt: millis('checked_at'),
      expiresAt: millis('expires_at').notNull(),
      baseline: boolean().notNull(),
      position: integer().notNull().default(0),
      outcome: text().$type<Outcome>(),
      snapshot: jsonb().$type<ProofValue>(),
      selectionDigest: text('selection_digest'),
    },
    (t) => [
      unique().on(t.workspaceId, t.packageId, t.auditId),
      index('work_evidence').on(t.workspaceId, t.packageId, t.checkedAt),
      index('evidence_expiry')
        .on(t.expiresAt)
        .where(sql`${t.auditId} is not null`),
      foreignKey({
        name: 'proof_package',
        columns: [t.workspaceId, t.packageId],
        foreignColumns: [packages.workspaceId, packages.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'proof_audit',
        columns: [t.workspaceId, t.auditId],
        foreignColumns: [results.workspaceId, results.id],
      }).onDelete('cascade'),
      check(
        'proof_status',
        sql`(${t.auditId} is null and ${t.snapshot} is null and ${t.checkedAt} is null and ${t.outcome} is null) or (${t.auditId} is not null and ${t.checkedAt} is not null and ${t.outcome} is not null and ((${t.baseline} and ${t.outcome}='baseline' and ${t.snapshot} is not null) or (not ${t.baseline} and ${t.outcome} in ('fixed','still_present','not_comparable','not_checked'))))`,
      ),
    ],
  )
  .enableRLS()
export const searchEvidence = data
  .table(
    'search_evidence',
    {
      id: uuid().notNull().defaultRandom().primaryKey(),
      workspaceId: workspace(),
      packageId: uuid('package_id').$type<PackageId>().notNull(),
      baseline: boolean().notNull(),
      checkedAt: millis('checked_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      binding: text().notNull(),
      snapshot: jsonb(),
    },
    (t) => [
      unique('search_measurement').on(t.workspaceId, t.packageId, t.checkedAt),
      index('search_evidence_expiry')
        .on(t.expiresAt)
        .where(sql`${t.snapshot} is not null`),
      foreignKey({
        name: 'search_proof_package',
        columns: [t.workspaceId, t.packageId],
        foreignColumns: [packages.workspaceId, packages.id],
      }).onDelete('cascade'),
      check(
        'search_proof_bound',
        sql`${t.binding} ~ '^[0-9a-f]{64}$' and ${t.checkedAt} < ${t.expiresAt} and (jsonb_typeof(${t.snapshot})='object' and octet_length(${t.snapshot}::text)<=16384)`,
      ),
    ],
  )
  .enableRLS()
// A frozen observation from stored rankings or market documents. Deleting the
// keyword or document removes the observation and its work package.
export const dataEvidence = data
  .table(
    'data_evidence',
    {
      id: uuid().notNull().defaultRandom().primaryKey(),
      workspaceId: workspace(),
      packageId: uuid('package_id').$type<PackageId>().notNull(),
      source: text().notNull(),
      baseline: boolean().notNull(),
      checkedAt: millis('checked_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      outcome: text().notNull(),
      keywordId: uuid('keyword_id'),
      documentId: uuid('document_id'),
      snapshot: jsonb().notNull(),
    },
    (t) => [
      unique('data_measurement').on(t.workspaceId, t.packageId, t.checkedAt),
      uniqueIndex('one_data_original')
        .on(t.workspaceId, t.packageId)
        .where(sql`${t.baseline}`),
      index('data_evidence_keyword').on(t.workspaceId, t.keywordId),
      index('data_evidence_document').on(t.workspaceId, t.documentId),
      foreignKey({
        name: 'data_proof_package',
        columns: [t.workspaceId, t.packageId],
        foreignColumns: [packages.workspaceId, packages.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'data_proof_keyword',
        columns: [t.workspaceId, t.keywordId],
        foreignColumns: [keywords.workspaceId, keywords.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'data_proof_document',
        columns: [t.workspaceId, t.documentId],
        foreignColumns: [documents.workspaceId, documents.id],
      }).onDelete('cascade'),
      check(
        'data_proof_bound',
        sql`${t.source} in ('ranking','gap','link','market','spam','answer_lab','study','comparison') and (${t.source}='ranking')=(${t.keywordId} is not null) and (${t.source} in ('ranking','market','spam','answer_lab','study','comparison'))=(${t.documentId} is null) and ${t.baseline}=(${t.outcome}='baseline') and ${t.outcome} in ('baseline','improved','unchanged','worse') and ${t.checkedAt} < ${t.expiresAt} and jsonb_typeof(${t.snapshot})='object' and ${t.snapshot}->>'source'=${t.source} and octet_length(${t.snapshot}::text)<=4096`,
      ),
    ],
  )
  .enableRLS()

// Proposals have no package until accepted. Never copy a supplier snapshot here.
export const suggestionReviews = data
  .table(
    'suggestion_review',
    {
      workspaceId: workspace(),
      audience: text('audience').notNull(),
      ref: text('ref').notNull(),
      id: uuid('id').notNull(),
      topic: text('topic').notNull(),
      reading: text('reading').notNull(),
      source: text('source').notNull(),
      action: text('action').notNull(),
      state: text('state').notNull(),
      at: millis('at').notNull(),
      actor: text('actor'),
      packageId: uuid('package_id'),
      until: millis('until'),
      pageKey: text('page_key'),
      rule: text('rule'),
      context: jsonb('context'),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.audience, t.ref] }),
      index('review_topic').on(t.workspaceId, t.topic, t.state),
      index('review_package').on(t.workspaceId, t.packageId),
      index('review_archive').on(t.workspaceId, t.state, t.at),
    ],
  )
  .enableRLS()
