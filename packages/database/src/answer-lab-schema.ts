import { sql } from 'drizzle-orm'
import {
  uuid,
  text,
  integer,
  boolean,
  jsonb,
  primaryKey,
  unique,
  index,
  uniqueIndex,
  foreignKey,
  check,
} from 'drizzle-orm/pg-core'
import { data, jobs, workspaces, organizations, millis } from './tenant-schema.ts'

export const labRuns = data
  .table(
    'answer_lab',
    {
      workspaceId: uuid('workspace_id').notNull(),
      organizationId: uuid('organization_id').notNull(),
      id: uuid().primaryKey(),
      number: integer().notNull(),
      beforeId: uuid('before_id'),
      request: uuid().notNull(),
      actor: text().notNull(),
      customerId: uuid('customer_id').notNull(),
      revision: integer().notNull(),
      question: text().notNull(),
      prompt: uuid(),
      promptVersion: integer('prompt_version'),
      target: text(),
      speaker: text(),
      market: text().notNull(),
      language: text().notNull(),
      device: text().notNull(),
      rule: integer().notNull(),
      requestHash: text('request_hash').notNull(),
      input: jsonb().notNull(),
      sources: jsonb().notNull(),
      selection: jsonb(),
      result: jsonb(),
      state: text().notNull(),
      reason: text(),
      createdAt: millis('created_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      removed: boolean().notNull(),
    },
    (t) => [
      unique('lab_site_id').on(t.workspaceId, t.id),
      unique('lab_site_number').on(t.workspaceId, t.number),
      unique('lab_request').on(t.workspaceId, t.actor, t.request),
      index('lab_site_time').on(t.workspaceId, t.createdAt),
      foreignKey({
        name: 'lab_runs_workspace_id_fk',
        columns: [t.workspaceId],
        foreignColumns: [workspaces.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'lab_runs_organization_id_fk',
        columns: [t.organizationId],
        foreignColumns: [organizations.id],
      }).onDelete('cascade'),
      check(
        'lab_reason',
        sql`${t.reason} in ('model_price','cancelled','expired','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted','provider_setup')`,
      ),
      check('lab_state', sql`${t.state} in ('queued','running','ready','partial','stopped','failed')`),
      check(
        'lab_limits',
        sql`${t.number}>0 and ${t.revision}>0 and ${t.rule}>0 and length(${t.question}) between 1 and 400 and length(${t.target})<=4096 and (${t.prompt} is null)=(${t.promptVersion} is null) and ${t.expiresAt} between ${t.createdAt}+1 and ${t.createdAt}+7776000000`,
      ),
      check(
        'lab_data',
        sql`jsonb_typeof(${t.input})='object' and octet_length(${t.input}::text)<=655360 and jsonb_typeof(${t.sources})='object' and octet_length(${t.sources}::text)<=1048576 and jsonb_array_length(${t.selection})<=24 and jsonb_typeof(${t.result})='object' and octet_length(${t.result}::text)<=1048576`,
      ),
    ],
  )
  .enableRLS()

export const labTexts = data
  .table(
    'answer_lab_text',
    {
      workspaceId: uuid('workspace_id').notNull(),
      organizationId: uuid('organization_id').notNull(),
      id: uuid().primaryKey(),
      runId: uuid('run_id').notNull(),
      origin: text().notNull(),
      page: text().notNull(),
      version: text().notNull(),
      words: text().notNull(),
      readAt: millis('read_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
    },
    (t) => [
      unique('lab_text_version').on(t.workspaceId, t.runId, t.origin, t.page, t.version),
      index('lab_text_expiry').on(t.expiresAt),
      foreignKey({
        name: 'lab_texts_workspace_id_fk',
        columns: [t.workspaceId],
        foreignColumns: [workspaces.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'lab_texts_organization_id_fk',
        columns: [t.organizationId],
        foreignColumns: [organizations.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'lab_texts_run_id_fk',
        columns: [t.workspaceId, t.runId],
        foreignColumns: [labRuns.workspaceId, labRuns.id],
      }).onDelete('cascade'),
      check(
        'lab_text_limits',
        sql`${t.origin} in ('own','cited') and length(${t.page}) between 1 and 1500 and length(${t.version}) between 1 and 200 and length(${t.words}) between 1 and 150000 and octet_length(${t.words})<=600000 and ${t.expiresAt} between ${t.readAt}+1 and ${t.readAt}+case ${t.origin} when 'own' then 7776000000 else 86400000 end`,
      ),
    ],
  )
  .enableRLS()

export const labJobs = jobs
  .table(
    'answer_lab',
    {
      workspaceId: uuid('workspace_id').notNull(),
      organizationId: uuid('organization_id').notNull(),
      id: uuid().primaryKey(),
      runId: uuid('run_id'),
      purpose: text().notNull(),
      actor: text().notNull(),
      customerId: uuid('customer_id').notNull(),
      buyerHash: text('buyer_hash').notNull(),
      stamp: text().notNull(),
      epoch: uuid().notNull(),
      delivery: uuid().notNull(),
      generation: uuid(),
      leaseUntil: millis('lease_until'),
      deadline: millis('deadline').notNull(),
      createdAt: millis('created_at').notNull(),
      state: text().notNull(),
      plan: jsonb(),
      orderId: uuid('order_id'),
      stop: boolean().notNull(),
      reason: text(),
      attempts: integer().notNull(),
    },
    (t) => [
      unique('lab_job_key').on(t.workspaceId, t.id),
      unique('lab_order').on(t.orderId),
      index('lab_deadline').on(t.state, t.deadline),
      uniqueIndex('lab_active')
        .on(t.workspaceId, t.actor)
        .where(sql`${t.state} in ('queued','running','waiting') and ${t.purpose}<>'calibrate'`),
      uniqueIndex('lab_one_job')
        .on(t.workspaceId, t.runId, t.purpose)
        .where(sql`${t.state} in ('queued','running','waiting','unknown')`),
      uniqueIndex('lab_checking')
        .on(t.workspaceId)
        .where(sql`${t.purpose}='calibrate' and ${t.state} in ('queued','running')`),
      foreignKey({
        name: 'lab_jobs_workspace_id_fk',
        columns: [t.workspaceId],
        foreignColumns: [workspaces.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'lab_jobs_organization_id_fk',
        columns: [t.organizationId],
        foreignColumns: [organizations.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'lab_jobs_run_id_fk',
        columns: [t.workspaceId, t.runId],
        foreignColumns: [labRuns.workspaceId, labRuns.id],
      }).onDelete('cascade'),
      check(
        'lab_job_reason',
        sql`${t.reason} in ('model_price','cancelled','expired','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted','provider_setup')`,
      ),
      check(
        'lab_job_state',
        sql`${t.state} in ('preview','queued','running','waiting','unknown','finished','failed','stopped') and ${t.purpose} in ('prepare','calibrate','answers','rewrite') and (${t.purpose}='calibrate')=(${t.runId} is null)`,
      ),
      check(
        'lab_job_limits',
        sql`${t.attempts}>=0 and ${t.deadline}>${t.createdAt} and (${t.state}<>'preview' or ${t.deadline}<=${t.createdAt}+300000) and (${t.plan} is null or (jsonb_typeof(${t.plan})='object' and ${t.plan}->>'channel'='selfhost' and (${t.plan}->>'maximumCents')::integer>=0 and ${t.plan}->'price' is not null and octet_length(${t.plan}::text)<=16384))`,
      ),
    ],
  )
  .enableRLS()

export const labParts = jobs
  .table(
    'answer_lab_part',
    {
      workspaceId: uuid('workspace_id').notNull(),
      organizationId: uuid('organization_id').notNull(),
      jobId: uuid('job_id').notNull(),
      part: integer().notNull(),
      operationId: uuid('operation_id').notNull(),
      state: text().notNull(),
      sentAt: millis('sent_at'),
      receiptId: text('receipt_id'),
      usd: text(),
      unbilled: boolean().notNull(),
      result: jsonb(),
      reason: text(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.jobId, t.part] }),
      unique('lab_operation').on(t.operationId),
      unique('lab_receipt').on(t.receiptId),
      index('lab_part_status').on(t.state, t.sentAt),
      foreignKey({
        name: 'lab_parts_workspace_id_fk',
        columns: [t.workspaceId],
        foreignColumns: [workspaces.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'lab_parts_organization_id_fk',
        columns: [t.organizationId],
        foreignColumns: [organizations.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'lab_parts_job_id_fk',
        columns: [t.workspaceId, t.jobId],
        foreignColumns: [labJobs.workspaceId, labJobs.id],
      }).onDelete('cascade'),
      check(
        'lab_part_reason',
        sql`${t.reason} in ('model_price','cancelled','expired','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted','provider_setup')`,
      ),
      check(
        'lab_part_limits',
        sql`${t.part} between 1 and 10 and ${t.state} in ('pending','sent','unknown','finished') and (${t.state}='pending')=(${t.sentAt} is null) and (${t.usd} is null or ${t.usd} ~ '^[0-9]{1,10}([.][0-9]{1,18})?$') and (${t.result} is null or (jsonb_typeof(${t.result})='object' and octet_length(${t.result}::text)<=65536 and jsonb_array_length(${t.result}->'sentences')<=20))`,
      ),
    ],
  )
  .enableRLS()

export const labChecks = data
  .table(
    'answer_lab_check',
    {
      workspaceId: uuid('workspace_id').notNull(),
      organizationId: uuid('organization_id').notNull(),
      answer: uuid().notNull(),
      rule: integer().notNull(),
      version: integer().notNull(),
      digest: text(),
      k: integer(),
      m: integer(),
      hits: jsonb(),
      pairs: jsonb(),
      reason: text(),
      dirty: boolean().notNull(),
      checkedAt: millis('checked_at'),
      expiresAt: millis('expires_at'),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.answer, t.rule] }),
      index('lab_dirty').on(t.dirty, t.workspaceId, t.checkedAt),
      foreignKey({
        name: 'lab_checks_workspace_id_fk',
        columns: [t.workspaceId],
        foreignColumns: [workspaces.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'lab_checks_organization_id_fk',
        columns: [t.organizationId],
        foreignColumns: [organizations.id],
      }).onDelete('cascade'),
      check(
        'lab_check_reason',
        sql`${t.reason} in ('model_price','cancelled','expired','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted','provider_setup')`,
      ),
      check(
        'lab_score_limits',
        sql`${t.rule}>0 and ${t.version}>=0 and ${t.k} between 1 and ${t.m}-1 and ${t.m} between 2 and 10 and jsonb_typeof(${t.hits})='object' and jsonb_typeof(${t.pairs})='object'`,
      ),
    ],
  )
  .enableRLS()
