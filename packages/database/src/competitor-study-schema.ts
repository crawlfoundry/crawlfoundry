import { sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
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
import { jobs, data, millis, workspaces } from './tenant-schema.ts'

const site = () => uuid('workspace_id').notNull()
const reason = () => text('reason')
const scope = () => jsonb('scope').notNull()
export const studies = jobs
  .table(
    'competitor_study',
    {
      id: uuid().defaultRandom().primaryKey(),
      workspaceId: site(),
      organizationId: uuid('organization_id').notNull(),
      customerId: uuid('customer_id').notNull(),
      actor: text().notNull(),
      grantId: uuid('grant_id'),
      epoch: uuid().notNull(),
      stamp: text().notNull(),
      generation: uuid().notNull(),
      requestId: uuid('request_id').notNull(),
      inputHash: text('input_hash').notNull(),
      host: text().notNull(),
      scope: scope(),
      number: millis('number').notNull(),
      sourceRefs: jsonb('source_refs').notNull(),
      version: integer().notNull().default(1),
      previousId: uuid('previous_id'),
      automatic: boolean().notNull().default(false),
      state: text().notNull(),
      reason: reason(),
      planned: integer().notNull().default(0),
      read: integer().notNull().default(0),
      skipped: integer().notNull().default(0),
      requests: integer().notNull().default(0),
      sends: integer().notNull().default(0),
      attempts: integer().notNull().default(0),
      maps: boolean().notNull().default(false),
      lastSent: millis('last_sent'),
      leaseUntil: millis('lease_until'),
      dueAt: millis('due_at').notNull(),
      cancelAt: millis('cancel_at'),
      deadline: millis('deadline').notNull(),
      createdAt: millis('created_at').notNull(),
      finishedAt: millis('finished_at'),
      expiresAt: millis('expires_at').notNull(),
    },
    (t) => [
      foreignKey({
        name: 'study_site',
        columns: [t.workspaceId],
        foreignColumns: [workspaces.id],
      }).onDelete('cascade'),
      unique('study_run').on(t.workspaceId, t.id),
      unique('study_number').on(t.workspaceId, t.number),
      unique('study_request').on(t.workspaceId, t.actor, t.requestId),
      uniqueIndex('study_active')
        .on(t.workspaceId)
        .where(sql`finished_at is null`),
      index('study_host').on(t.workspaceId, t.host, t.createdAt),
      index('study_due')
        .on(t.dueAt)
        .where(sql`finished_at is null`),
      index('study_expiry').on(t.expiresAt),
      index('study_lease')
        .on(t.leaseUntil)
        .where(sql`lease_until is not null`),
      index('study_pace').on(t.host, t.lastSent),
      check(
        'study_reason',
        sql`reason in ('model_price','no_access','no_data','robots','throttled','deadline','interrupted','gateway_off','invalid_response','unknown_receipt')`,
      ),
      check(
        'study_bounds',
        sql`state in ('queued','reading','evaluating','cancelling','completed','partial','cancelled','failed')
 and (finished_at is null)=(state in ('queued','reading','evaluating','cancelling'))
 and (state<>'failed' or reason is not null) and requests between 0 and 230 and sends between 0 and least(200,requests)
 and planned between 0 and 200 and "read" >=0 and skipped>=0 and "read"+skipped<=planned
 and jsonb_typeof(scope)='object' and octet_length(scope::text)<=60000 and host=scope->>'host'
 and jsonb_typeof(source_refs)='object' and octet_length(source_refs::text)<=1048576
 and expires_at<=created_at+7776000000 and deadline<=created_at+1800000`,
      ),
    ],
  )
  .enableRLS()

const child = (name: string, workspaceId: AnyPgColumn, runId: AnyPgColumn) =>
  foreignKey({
    name,
    columns: [workspaceId, runId],
    foreignColumns: [studies.workspaceId, studies.id],
  }).onDelete('cascade')

export const studyPages = data
  .table(
    'competitor_study_page',
    {
      workspaceId: site(),
      runId: uuid('run_id').notNull(),
      pageKey: text('page_key').notNull(),
      url: text().notNull(),
      slot: integer(),
      attempt: integer().notNull().default(0),
      status: text().notNull(),
      measuredAt: millis('measured_at'),
      measurement: jsonb(),
      projection: jsonb(),
      sitemap: jsonb(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.runId, t.pageKey] }),
      unique('study_slot').on(t.runId, t.slot),
      child('study_page_run', t.workspaceId, t.runId),
      index('study_reuse').on(t.workspaceId, t.pageKey, t.measuredAt),
      check(
        'study_page_bounds',
        sql`(slot is null or slot between 1 and 200) and length(page_key)<=2100 and length(url)<=2100 and
 status in ('waiting','started','read','skipped','listed') and attempt between 0 and 3
 and (measurement is null or (jsonb_typeof(measurement)='object' and octet_length(measurement::text)<=8192))
 and (projection is null or (jsonb_typeof(projection)='object' and octet_length(projection::text)<=8192))`,
      ),
    ],
  )
  .enableRLS()
export const studyResults = data
  .table(
    'competitor_study_result',
    {
      workspaceId: site(),
      runId: uuid('run_id').notNull(),
      result: jsonb().notNull(),
      variants: jsonb(),
      preview: jsonb(),
      brief: uuid(),
      wordingState: text('wording_state').notNull(),
      reason: reason(),
      sent: boolean().notNull().default(false),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.runId] }),
      child('study_result_run', t.workspaceId, t.runId),
      unique('study_brief').on(t.brief),
      check(
        'study_text_reason',
        sql`reason in ('model_price','no_access','no_data','robots','throttled','deadline','interrupted','gateway_off','invalid_response','unknown_receipt')`,
      ),
      check(
        'study_result_bounds',
        sql`jsonb_typeof(result)='object' and jsonb_array_length(result->'ideas')<=7 and
 octet_length(result::text)<=1048576 and wording_state in ('idle','pending','ready','failed')
 and (preview is null or octet_length(preview::text)<=65536) and (variants is null or octet_length(variants::text)<=131072)`,
      ),
    ],
  )
  .enableRLS()
export const studyWatches = data
  .table(
    'competitor_study_watch',
    {
      workspaceId: site(),
      actor: text().notNull(),
      scope: scope(),
      selection: text().notNull(),
      enabled: boolean().notNull(),
      stamp: text().notNull(),
      epoch: uuid().notNull(),
      grantId: uuid('grant_id'),
      seen: millis('seen').notNull(),
      dueAt: millis('due_at').notNull(),
      lastSource: text('last_source'),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.actor, t.selection] }),
      foreignKey({
        name: 'study_watch_site',
        columns: [t.workspaceId],
        foreignColumns: [workspaces.id],
      }).onDelete('cascade'),
      index('study_watch_due')
        .on(t.dueAt)
        .where(sql`enabled`),
      check('study_watch_bound', sql`jsonb_typeof(scope)='object' and octet_length(scope::text)<=60000`),
    ],
  )
  .enableRLS()
