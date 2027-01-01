import { sql } from 'drizzle-orm'
import {
  uuid,
  text,
  integer,
  smallint,
  boolean,
  jsonb,
  primaryKey,
  unique,
  uniqueIndex,
  index,
  check,
  foreignKey,
} from 'drizzle-orm/pg-core'
import type { AuditId, OperationId, UrlId } from '@crawlfoundry/contracts/access'
import type {
  Operation,
  OperationState,
  AuditJobInput,
  AuditSummary,
} from '@crawlfoundry/contracts/audit'
import type { CrawlScope } from '@crawlfoundry/contracts/fetch'
import type {
  Rule,
  Observations,
  Placement,
  Occurrence,
  CrawlData,
} from '@crawlfoundry/contracts/evidence'
import { jobs, organization, app, workspace, millis, money, data, customers } from './tenant-schema.ts'
import { computePrices } from './billing-schema.ts'

export const operation = () =>
  uuid('operation_id')
    .$type<OperationId>()
    .notNull()
    .references(() => operations.id)
export const requests = jobs
  .table(
    'request',
    {
      organizationId: organization(),
      actor: text().notNull(),
      command: text().notNull(),
      key: uuid().notNull(),
      hash: text().notNull(),
      operationId: uuid('operation_id').$type<OperationId>(),
      rejected: boolean().notNull().default(false),
    },
    (t) => [primaryKey({ columns: [t.organizationId, t.actor, t.command, t.key] })],
  )
  .enableRLS()
// Each renewal gets a new immutable approval. Queued jobs cannot follow a replacement.
export const httpsApprovals = app
  .table(
    'https_approval',
    {
      id: uuid().primaryKey().defaultRandom(),
      workspaceId: workspace(),
      organizationId: organization(),
      epoch: uuid().notNull(),
      actor: text().notNull(),
      membership: uuid().notNull(),
      memberRevision: integer('member_revision').notNull(),
      version: integer().notNull(),
      origin: text().notNull(),
      slot: smallint().notNull(),
      approvedAt: millis('approved_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      revokedAt: millis('revoked_at'),
      seen: millis('seen'),
    },
    (t) => [
      unique().on(t.workspaceId, t.version),
      check(
        'https_approval_scope',
        sql`${t.version}>0 and ${t.slot} between 0 and 31 and ${t.origin} ~ '^https://[a-z0-9.-]+[.](example|test)$' and ${t.expiresAt}>${t.approvedAt} and ${t.expiresAt}-${t.approvedAt}<=86400000`,
      ),
    ],
  )
  .enableRLS()
export const publicHttpsApprovals = app
  .table(
    'public_https_approval',
    {
      id: uuid().primaryKey().defaultRandom(),
      workspaceId: workspace(),
      organizationId: organization(),
      customerId: uuid('customer_id').notNull(),
      epoch: uuid().notNull(),
      actor: text().notNull(),
      version: integer().notNull(),
      origin: text().notNull(),
      // Retain the identity of a deleted binding without keeping its credentials.
      sourceId: uuid('source_id'),
      cadence: text(),
      fileDigest: text('file_digest'),
      maxPages: integer('max_pages').notNull().default(5000),
      fileSession: text('file_session'),
      fileState: text('file_state'),
      fileAttemptedAt: millis('file_attempted_at'),
      authority: text().notNull(),
      approvedAt: millis('approved_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      revokedAt: millis('revoked_at'),
      seen: millis('seen'),
      lease: uuid(),
      leaseUntil: millis('lease_until'),
      request: uuid(),
    },
    (t) => [
      unique().on(t.workspaceId, t.version),
      uniqueIndex('public_https_one_origin')
        .on(t.origin)
        .where(sql`${t.revokedAt} is null`),
      check(
        'public_https_pages',
        sql`${t.maxPages}=5000 or (${t.maxPages}=10000 and ${t.fileDigest} is not null
          and ${t.sourceId} is null and ${t.cadence} is null)`,
      ),
      check(
        'public_https_lifetime',
        sql`${t.version}>0 and ${t.origin} ~ '^https://[a-z0-9.-]+[.][a-z0-9-]+$' and ${t.expiresAt}>${t.approvedAt}
          and (${t.cadence} is null or (${t.cadence} in ('hourly','daily','weekly') and ${t.lease} is null))
          and ${t.expiresAt}-${t.approvedAt}<=case ${t.cadence} when 'weekly' then 2419200000 when 'daily' then 604800000 else 86400000 end`,
      ),
      check('public_https_lease', sql`num_nonnulls(${t.lease},${t.leaseUntil},${t.request}) in (0,3)`),
      check(
        'public_https_method',
        sql`num_nonnulls(${t.sourceId},${t.fileDigest})<=1 and ${t.fileDigest} ~ '^[0-9a-f]{64}$' and
          (${t.fileState} is null or (${t.fileDigest} is not null and ${t.fileSession} is not null and
            ${t.lease} is not null and ${t.fileState} in ('pending','checking','verified','denied','unavailable')))`,
      ),
    ],
  )
  .enableRLS()
export const operations = jobs
  .table(
    'operation',
    {
      id: uuid().$type<OperationId>().primaryKey(),
      organizationId: organization(),
      workspaceId: workspace(),
      customerId: uuid('customer_id').notNull(),
      actor: text().notNull(),
      input: jsonb().$type<AuditJobInput>().notNull(),
      createdAt: millis('created_at').notNull(),
      status: text().$type<OperationState>().notNull(),
      reason: text().$type<Operation['reason']>(),
      resultId: uuid('result_id').$type<AuditId>().notNull().unique(),
      generation: integer().notNull().default(0),
      leaseUntil: millis('lease_until'),
      startedAt: millis('started_at'),
      cancelRequestedAt: millis('cancel_requested_at'),
      price: money('price'),
      priceVersion: integer('price_version').notNull(),
      accessRevision: text('access_revision').notNull(),
      httpsApprovalId: uuid('https_approval_id').references(() => httpsApprovals.id),
      publicHttpsApprovalId: uuid('public_https_approval_id').references(() => publicHttpsApprovals.id),
      ownerVerifiedAt: millis('owner_verified_at'),
      // A crawl priced by our own computing (compute_price.sql): the price version,
      // the reserved maximum and, once settled, the charge with the pages and
      // rendered pages it was computed from. Null for free runs.
      computeVersion: integer('compute_version').references(() => computePrices.version),
      computeMaximum: integer('compute_maximum'),
      computeCharged: integer('compute_charged'),
      computePages: integer('compute_pages'),
      computeRendered: integer('compute_rendered'),
      // A separate maximum only for legacy runs. New offers include this
      // exposure in computeMaximum and freeze the number of eligible URLs.
      computeLab: integer('compute_lab'),
      computeLabUrls: integer('compute_lab_urls'),
    },
    (t) => [
      unique().on(t.workspaceId, t.id, t.resultId),
      check(
        'op_compute',
        sql`(${t.computeVersion} is null)=(${t.computeMaximum} is null)
        and (${t.computeVersion} is null or (${t.computeMaximum}>0 and ${t.price}=0 and ${t.input}->>'mode'='http'))
        and (${t.computeCharged} is null)=(${t.computePages} is null)
        and (${t.computeCharged} is null)=(${t.computeRendered} is null)
        and (${t.computeCharged} is null or (${t.computeVersion} is not null
          and ${t.computeCharged} between 0 and ${t.computeMaximum}
          and ${t.computePages}>=0 and ${t.computeRendered} between 0 and ${t.computePages}))`,
      ),
      check(
        'op_compute_lab',
        sql`${t.computeLab} is null or (${t.computeVersion} is not null and ${t.computeLab}>=0)`,
      ),
      check(
        'op_compute_urls',
        sql`${t.computeLabUrls} is null or (${t.computeLab} is not null
          and ${t.computeLabUrls} between 1 and least(100,(${t.input}->>'pageLimit')::integer))`,
      ),
      index('operations_by_workspace').on(t.workspaceId, t.createdAt),
      check(
        'public_https_proof',
        sql`(${t.publicHttpsApprovalId} is null)=(${t.ownerVerifiedAt} is null) and (${t.publicHttpsApprovalId} is null or ${t.httpsApprovalId} is null)`,
      ),
      check(
        'op_state',
        sql`${t.status} in ('queued','running','acceptance_unknown','completed','blocked','unresolved','failed','cancelled')`,
      ),
      check(
        'op_cancellation',
        sql`case when ${t.cancelRequestedAt} is null then ${t.status}<>'cancelled' else ${t.status} in ('running','acceptance_unknown','cancelled','unresolved') end`,
      ),
      check('price_nonnegative', sql`${t.price}>=0`),
    ],
  )
  .enableRLS()
export const publicHttpsSchedules = app
  .table(
    'public_https_schedule',
    {
      approvalId: uuid('approval_id')
        .primaryKey()
        .references(() => publicHttpsApprovals.id),
      requestId: uuid('request_id').notNull().unique(),
      createdAt: millis('created_at').notNull(),
      firstAt: millis('first_at').notNull(),
      pageLimit: smallint('page_limit').notNull(),
      runs: smallint().notNull(),
      zone: text().notNull(),
      // Fixed for every slot of this series. Older series keep both defaults.
      scope: jsonb().$type<CrawlScope>(),
      sitemap: boolean().notNull().default(false),
      assets: boolean().notNull().default(false),
    },
    (t) => [
      check(
        'public_schedule_range',
        sql`${t.pageLimit} between 1 and 25 and ${t.runs} between 2 and 7 and ${t.firstAt}>${t.createdAt} and ${t.zone}='UTC'`,
      ),
      check(
        'public_schedule_scope',
        sql`(${t.scope} is null or (jsonb_typeof(${t.scope})='object' and ${t.scope}<>'{}'::jsonb))
        and (${t.pageLimit}>1 or (${t.scope} is null and not ${t.sitemap}))`,
      ),
    ],
  )
  .enableRLS()
export const publicHttpsSlots = jobs
  .table(
    'public_https_slot',
    {
      id: uuid().primaryKey().defaultRandom(),
      approvalId: uuid('approval_id')
        .notNull()
        .references(() => publicHttpsSchedules.approvalId),
      plannedAt: millis('planned_at').notNull(),
      state: text().notNull(),
      lease: uuid(),
      startedAt: millis('started_at'),
      finishedAt: millis('finished_at'),
      operationId: uuid('operation_id')
        .unique()
        .references(() => operations.id),
      reason: text(),
    },
    (t) => [
      unique().on(t.approvalId, t.plannedAt),
      index('public_slot_due')
        .on(t.plannedAt)
        .where(sql`${t.finishedAt} is null`),
      check(
        'public_slot_state',
        sql`${t.state} in ('scheduled','checking','verifying','verified','queued','missed','blocked','stopped','failed')
        and (${t.state} in ('checking','verifying','verified'))=(${t.lease} is not null)
        and (${t.state} in ('queued','missed','blocked','stopped','failed'))=(${t.finishedAt} is not null)
        and (${t.state}='queued')=(${t.operationId} is not null)`,
      ),
    ],
  )
  .enableRLS()
export const results = data
  .table(
    'audit',
    {
      id: uuid().$type<AuditId>().primaryKey(),
      workspaceId: workspace(),
      operationId: operation().unique(),
      checkedAt: millis('checked_at').notNull(),
      domain: text().notNull(),
      revision: integer().notNull(),
      pageLimit: integer('page_limit').notNull(),
      pagesChecked: integer('pages_checked').notNull(),
      findingCount: integer('finding_count').notNull(),
      warningCount: integer('warning_count').notNull().default(0),
      internalTrace: text('internal_trace'),
      coverage: text().$type<'partial' | 'complete'>().notNull(),
      source: text().$type<AuditSummary['source']>().notNull(),
      ruleVersion: integer('rule_version'),
      normalization: integer(),
      nextAction: text('next_action').$type<'review_findings' | 'repeat_audit'>().notNull(),
      // Published from the stored checkpoint of a lost run. Never complete.
      interrupted: boolean().notNull().default(false),
    },
    (t) => [
      check('valid_warnings', sql`${t.warningCount} between 0 and ${t.findingCount}`),
      check('interrupted_partial', sql`not ${t.interrupted} or ${t.coverage}='partial'`),
      unique().on(t.workspaceId, t.id),
      unique().on(t.workspaceId, t.revision),
      index('audits_by_time').on(t.workspaceId, t.checkedAt.desc(), t.revision.desc()),
      foreignKey({
        columns: [t.workspaceId, t.operationId, t.id],
        foreignColumns: [operations.workspaceId, operations.id, operations.resultId],
      }),
    ],
  )
  .enableRLS()
// A receipt grants only the approved static result. Its original job, its
// author and its accounting remain in the source organization's namespace.
export const transferredAudits = data
  .table(
    'transferred_audit',
    {
      workspaceId: workspace(),
      auditId: uuid('audit_id').$type<AuditId>().notNull(),
      organizationId: organization(),
      customerId: uuid('customer_id').notNull(),
      accessRevision: integer('access_revision').notNull(),
      acceptedAt: millis('accepted_at').notNull(),
      fingerprint: text().notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.auditId] }),
      foreignKey({
        name: 'transferred_result',
        columns: [t.workspaceId, t.auditId],
        foreignColumns: [results.workspaceId, results.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'receiving_customer',
        columns: [t.organizationId, t.customerId],
        foreignColumns: [customers.organizationId, customers.id],
      }),
      check(
        'transfer_receipt',
        sql`${t.accessRevision}>0 and ${t.acceptedAt}>0 and ${t.fingerprint} ~ '^[0-9a-f]{64}$'`,
      ),
    ],
  )
  .enableRLS()
export const intents = jobs
  .table(
    'intent',
    {
      workspaceId: workspace(),
      operationId: operation().primaryKey(),
      effectId: uuid('effect_id').notNull().unique(),
      createdAt: millis('created_at').notNull(),
      nextCheckAt: millis('next_check_at').notNull(),
      checks: integer().notNull().default(0),
      alerted: boolean().notNull().default(false),
      receipt: text(),
      resolvedAt: millis('resolved_at'),
      cost: integer(),
      attempts: integer().notNull().default(1),
    },
    (t) => [
      index('due_intents')
        .on(t.nextCheckAt)
        .where(sql`${t.resolvedAt} is null`),
    ],
  )
  .enableRLS()
// The single checkpoint of a confirmed free public HTML audit. Only the
// worker functions in audit_progress.sql reach it. No role may select it.
export const auditProgress = jobs
  .table(
    'audit_progress',
    {
      operationId: operation().primaryKey(),
      workspaceId: workspace(),
      effectId: uuid('effect_id')
        .notNull()
        .references(() => intents.effectId, { onDelete: 'cascade' }),
      generation: integer().notNull(),
      savedAt: millis('saved_at').notNull(),
      details: jsonb().$type<CrawlData>().notNull(),
    },
    (t) => [
      check(
        'audit_progress_bounds',
        sql`${t.generation}>0 and ${t.savedAt}>0 and jsonb_typeof(${t.details})='object' and octet_length(${t.details}::text)<=67108864`,
      ),
    ],
  )
  .enableRLS()

export const urls = data
  .table(
    'url_ref',
    {
      workspaceId: workspace(),
      id: uuid().$type<UrlId>().notNull().defaultRandom(),
      normalization: integer().notNull(),
      path: text().notNull(),
      host: smallint().notNull().default(0),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.id] }),
      uniqueIndex('url_ref_host_identity').on(t.workspaceId, t.normalization, t.path, t.host),
      check('url_ref_host_check', sql`${t.host} between 0 and 30000`),
    ],
  )
  .enableRLS()
export const pages = data
  .table(
    'audit_page',
    {
      workspaceId: workspace(),
      auditId: uuid('audit_id').$type<AuditId>().notNull(),
      ordinal: integer().notNull(),
      urlId: uuid('url_id').$type<UrlId>().notNull(),
      status: integer().notNull(),
      facts: jsonb().$type<Observations>(),
      contentProfile: text('content_profile'),
      contentScore: jsonb('content_score'),
      issues: text().array().$type<Rule[]>().notNull(),
      incoming: integer().notNull().default(0),
      outgoing: integer().notNull().default(0),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.auditId, t.ordinal] }),
      unique().on(t.workspaceId, t.urlId, t.auditId),
      foreignKey({
        name: 'page_audit',
        columns: [t.workspaceId, t.auditId],
        foreignColumns: [results.workspaceId, results.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'page_url',
        columns: [t.workspaceId, t.urlId],
        foreignColumns: [urls.workspaceId, urls.id],
      }),
      check('page_status', sql`${t.status}=200 or ${t.status}=204 or ${t.status} between 400 and 599`),
      check('page_ordinal', sql`${t.ordinal}>=0`),
    ],
  )
  .enableRLS()
export const edges = data
  .table(
    'audit_edge',
    {
      workspaceId: workspace(),
      auditId: uuid('audit_id').$type<AuditId>().notNull(),
      src: integer().notNull(),
      dst: integer().notNull(),
      placement: text().$type<Placement>().notNull(),
      amount: integer().notNull(),
      flags: smallint().notNull().default(0),
      anchor: text(),
      emptyAnchor: boolean('empty_anchor'),
      requested: text(),
      extra: jsonb().$type<Occurrence[]>(),
    },
    (t) => [
      primaryKey({ columns: [t.auditId, t.src, t.dst, t.placement] }),
      foreignKey({
        name: 'edge_source',
        columns: [t.workspaceId, t.auditId, t.src],
        foreignColumns: [pages.workspaceId, pages.auditId, pages.ordinal],
      }).onDelete('cascade'),
      foreignKey({
        name: 'edge_target',
        columns: [t.workspaceId, t.auditId, t.dst],
        foreignColumns: [pages.workspaceId, pages.auditId, pages.ordinal],
      }).onDelete('cascade'),
      index('edge_by_target').on(t.auditId, t.dst),
      check(
        'edge_attributes',
        sql`${t.flags} between 0 and 7 and (${t.extra} is null or (jsonb_typeof(${t.extra})='array' and jsonb_array_length(${t.extra})+1=${t.amount}))`,
      ),
      check('edge_amount', sql`${t.amount} between 1 and 1000`),
      check('edge_position', sql`${t.placement} in ('content','navigation','footer')`),
    ],
  )
  .enableRLS()
// Repeated blocks point to the first identical block from this audit.
export const templates = data
  .table(
    'edge_template',
    {
      workspaceId: workspace(),
      auditId: uuid('audit_id').$type<AuditId>().notNull(),
      src: integer().notNull(),
      exemplar: integer().notNull(),
      placement: text().$type<Exclude<Placement, 'content'>>().notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.auditId, t.src, t.placement] }),
      foreignKey({
        name: 'template_source',
        columns: [t.workspaceId, t.auditId, t.src],
        foreignColumns: [pages.workspaceId, pages.auditId, pages.ordinal],
      }).onDelete('cascade'),
      foreignKey({
        name: 'template_reference',
        columns: [t.workspaceId, t.auditId, t.exemplar],
        foreignColumns: [pages.workspaceId, pages.auditId, pages.ordinal],
      }).onDelete('cascade'),
      index('template_by_source').on(t.auditId, t.exemplar, t.placement),
      check('template_earlier', sql`${t.exemplar}<${t.src}`),
      check('template_position', sql`${t.placement} in ('navigation','footer')`),
    ],
  )
  .enableRLS()
