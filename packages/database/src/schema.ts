import { sql } from 'drizzle-orm'
import { welcomeTables } from './gift-schema.ts'
import {
  pgSchema,
  uuid,
  text,
  integer,
  smallint,
  boolean,
  timestamp,
  jsonb,
  primaryKey,
  unique,
  uniqueIndex,
  index,
  bigint,
  check,
  foreignKey,
} from 'drizzle-orm/pg-core'
import type {
  WorkspaceId,
  OrganizationId,
  AuditId,
  OperationId,
  PackageId,
  UrlId,
} from '@crawlfoundry/contracts/access'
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
  ProofValue,
  Outcome,
  CrawlData,
} from '@crawlfoundry/contracts/evidence'
export const app = pgSchema('app')
export const jobs = pgSchema('jobs')
export const billing = pgSchema('billing')
export const data = pgSchema('data')
export const auth = pgSchema('auth')
const millis = (name: string) => bigint(name, { mode: 'number' })
const instant = (name: string) => timestamp(name, { withTimezone: true })
const organization = () =>
  uuid('organization_id')
    .$type<OrganizationId>()
    .notNull()
    .references(() => organizations.id)
const workspace = () =>
  uuid('workspace_id')
    .$type<WorkspaceId>()
    .notNull()
    .references(() => workspaces.id)
const operation = () =>
  uuid('operation_id')
    .$type<OperationId>()
    .notNull()
    .references(() => operations.id)
const money = (name: string) => integer(name).notNull().default(0)

// The authentication library owns these four tables. No SEO data belongs here.
export const users = auth.table('user', {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean().notNull().default(false),
  image: text(),
  createdAt: instant('createdAt').notNull(),
  updatedAt: instant('updatedAt').notNull(),
})
export const appearance = app
  .table(
    'appearance',
    {
      userId: text('user_id')
        .primaryKey()
        .references(() => users.id, { onDelete: 'cascade' }),
      locale: text(),
      theme: text(),
      version: uuid().notNull().defaultRandom(),
    },
    (t) => [
      check(
        'appearance_values',
        sql`(${t.locale} is null and ${t.theme} is null) or (${t.locale} is not null and ${t.theme} is not null and ${t.locale} in ('de','en') and ${t.theme} in ('light','dark'))`,
      ),
    ],
  )
  .enableRLS()
export const sessions = auth.table(
  'session',
  {
    id: text().primaryKey(),
    token: text().notNull().unique(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: instant('expiresAt').notNull(),
    createdAt: instant('createdAt').notNull(),
    updatedAt: instant('updatedAt').notNull(),
    ipAddress: text(),
    userAgent: text(),
  },
  (t) => [index('sessions_by_user').on(t.userId)],
)
export const accounts = auth.table(
  'account',
  {
    id: text().primaryKey(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: instant('accessTokenExpiresAt'),
    refreshTokenExpiresAt: instant('refreshTokenExpiresAt'),
    scope: text(),
    password: text(),
    createdAt: instant('createdAt').notNull(),
    updatedAt: instant('updatedAt').notNull(),
  },
  (t) => [unique().on(t.providerId, t.accountId), index('accounts_by_user').on(t.userId)],
)
export const verification = auth.table('verification', {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: instant('expiresAt').notNull(),
  createdAt: instant('createdAt').notNull(),
  updatedAt: instant('updatedAt').notNull(),
})
const moduleSelection = () => ({
  disabledModules: text('disabled_modules')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  modulesVersion: integer('modules_version').notNull().default(0),
})
export const installation = app.table(
  'installation',
  {
    id: boolean().primaryKey().default(true),
    epoch: uuid().notNull(),
    policy: text().notNull(),
    paused: boolean().notNull().default(false),
    enabled: boolean().notNull().default(true),
    allowOrganizations: boolean('allow_organizations').notNull().default(true),
    ...moduleSelection(),
    operatorId: text('operator_id').references(() => users.id),
    setupHash: text('setup_hash'),
    setupUntil: millis('setup_until'),
    backupAt: millis('backup_at'),
    verifiedAt: millis('verified_at'),
    recoveredAt: millis('recovered_at'),
    sourceBackupAt: millis('source_backup_at'),
  },
  (t) => [
    check('single_installation', sql`${t.id}`),
    check(
      'setup_pair',
      sql`(${t.setupHash} is null)=(${t.setupUntil} is null) and (${t.operatorId} is null or ${t.setupHash} is null)`,
    ),
  ],
)
export const systemEvents = app.table(
  'system_event',
  {
    id: uuid().defaultRandom().primaryKey(),
    at: millis('at').notNull(),
    event: text().notNull(),
    actor: text(),
    target: uuid(),
  },
  (t) => [index('system_event_time').on(t.at)],
)
// A non-reversible deletion receipt is kept apart from workspace data so an
// older backup can be reconciled before any account becomes active.
export const erasures = app
  .table('erasure', { digest: text().primaryKey(), erasedAt: millis('erased_at').notNull() })
  .enableRLS()
export const serviceChecks = app.table('service_check', {
  name: text().primaryKey(),
  seen: millis('seen').notNull(),
  ready: boolean().notNull(),
})
export const organizations = app.table('organization', {
  revision: integer().notNull().default(0),
  ...moduleSelection(),
  id: uuid().$type<OrganizationId>().primaryKey(),
  name: text().notNull(),
})
export const customers = app.table(
  'customer',
  { id: uuid().primaryKey(), organizationId: organization(), name: text() },
  (t) => [unique().on(t.organizationId, t.id)],
)
export const workspaces = app
  .table(
    'workspace',
    {
      id: uuid().$type<WorkspaceId>().primaryKey(),
      organizationId: organization(),
      customerId: uuid('customer_id').notNull(),
      domain: text().notNull(),
      origin: text(),
      sampleTitle: text('sample_title'),
      sampleDescription: text('sample_description'),
      displayName: text('display_name'),
      market: text().notNull().default('DE'),
      language: text().notNull().default('de'),
      pageLimit: integer('page_limit').notNull().default(25),
      preferencesRevision: integer('preferences_revision').notNull().default(0),
      offline: boolean().notNull().default(false),
      revision: integer().notNull().default(0),
      accessRevision: integer('access_revision').notNull().default(0),
    },
    (t) => [
      unique().on(t.organizationId, t.domain),
      check(
        'workspace_defaults',
        sql`${t.market} ~ '^[A-Z]{2}$' and ${t.language} in ('de','en') and ${t.pageLimit} between 1 and 25 and ${t.preferencesRevision}>=0 and (${t.displayName} is null or length(${t.displayName}) between 1 and 100) and (not ${t.offline} or ${t.origin} is null)`,
      ),
      foreignKey({
        columns: [t.organizationId, t.customerId],
        foreignColumns: [customers.organizationId, customers.id],
      }),
    ],
  )
  .enableRLS()
export const auditPreferences = app
  .table(
    'audit_preferences',
    {
      workspaceId: uuid('workspace_id')
        .$type<WorkspaceId>()
        .primaryKey()
        .references(() => workspaces.id, { onDelete: 'cascade' }),
      revision: integer().notNull(),
      options: jsonb().notNull(),
    },
    (t) => [
      check(
        'audit_preferences_bounds',
        sql`${t.revision}>0 and jsonb_typeof(${t.options})='object' and octet_length(${t.options}::text)<=16384`,
      ),
    ],
  )
  .enableRLS()
// Raw credentials never leave the server. The public projection lives in
// measurement.sql and deliberately excludes the sealed login and refresh lease.
export const sources = data
  .table(
    'measurement_source',
    {
      workspaceId: workspace(),
      organizationId: organization(),
      customerId: uuid('customer_id').notNull(),
      feature: text().notNull(),
      id: uuid().notNull().defaultRandom().unique(),
      epoch: uuid().notNull(),
      provider: text().notNull(),
      target: text().notNull(),
      label: text().notNull(),
      sealed: text(),
      fingerprint: text().notNull(),
      createdAt: millis('created_at').notNull(),
      attemptedAt: millis('attempted_at'),
      fetchedAt: millis('fetched_at'),
      receivedAt: millis('received_at'),
      lease: uuid(),
      failure: text(),
      snapshot: jsonb(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.feature] }),
      check(
        'source_type',
        sql`(${t.feature}='monitoring' and ${t.provider} in ('tracking','umami','matomo','plausible','cloudflare','ga4')) or (${t.feature}='googleSearch' and ${t.provider}='gsc')`,
      ),
      check(
        'source_bound',
        sql`length(${t.target}) between 1 and 500 and length(${t.label}) between 1 and 500 and ${t.fingerprint} ~ '^[0-9a-f]{64}$' and ((${t.provider}='tracking' and ${t.sealed} is null) or (${t.provider}<>'tracking' and ${t.sealed} is not null and length(${t.sealed}) between 48 and 32768))`,
      ),
      check(
        'source_snapshot',
        sql`(${t.snapshot} is null and ${t.fetchedAt} is null) or (${t.snapshot} is not null and ${t.fetchedAt} is not null and jsonb_typeof(${t.snapshot})='object' and octet_length(${t.snapshot}::text)<=12582912 and ${t.snapshot}->>'kind'=case when ${t.feature}='googleSearch' then 'search' else 'traffic' end)`,
      ),
    ],
  )
  .enableRLS()
// One revocable authorization per source. Replacing the connection discards it.
export const dailyReports = data
  .table(
    'daily_report',
    {
      source: uuid()
        .primaryKey()
        .references(() => sources.id, { onDelete: 'cascade' }),
      version: uuid().notNull().defaultRandom(),
      actor: text().references(() => users.id, { onDelete: 'cascade' }),
      authority: text(),
      zone: text().notNull().default('UTC'),
      nextAt: millis('next_at'),
      delivery: uuid().unique(),
      queuedAt: millis('queued_at'),
      ready: boolean().notNull().default(false),
      startedAt: millis('started_at'),
      scheduledAt: millis('scheduled_at'),
      lease: uuid(),
      finishedAt: millis('finished_at'),
      failure: text(),
    },
    (t) => [
      check(
        'daily_bound',
        sql`${t.zone}='UTC' and (${t.actor} is null)=(${t.nextAt} is null) and (${t.authority} is null)=(${t.actor} is null) and (${t.authority} is null or ${t.authority} ~ '^[0-9a-f]{64}$') and (${t.delivery} is null)=(${t.queuedAt} is null) and (not ${t.ready} or ${t.delivery} is not null) and (${t.lease} is null or (${t.startedAt} is not null and ${t.finishedAt} is null))`,
      ),
      index('daily_due').on(t.nextAt),
      index('daily_started').on(t.startedAt),
    ],
  )
  .enableRLS()
// Two sanitized URL observations per connected Search Console property.
export const inspectionHistory = data
  .table(
    'inspection_history',
    {
      source: uuid()
        .notNull()
        .references(() => sources.id, { onDelete: 'cascade' }),
      url: text().notNull(),
      checkedAt: millis('checked_at').notNull(),
      current: jsonb().notNull(),
      previousAt: millis('previous_at'),
      previous: jsonb(),
      attemptedAt: millis('attempted_at').notNull(),
      failure: text(),
    },
    (t) => [
      primaryKey({ columns: [t.source, t.url] }),
      index('inspection_recent').on(t.source, t.checkedAt),
      check(
        'inspection_history_limits',
        sql`octet_length(${t.url}) between 8 and 1100 and ${t.url} ~ '^https?://[^@?# ]+/' and ${t.url} !~ '[?#@ ]' and ${t.checkedAt}>0 and ${t.attemptedAt}>=${t.checkedAt} and (${t.previousAt} is null)=(${t.previous} is null) and (${t.previousAt} is null or ${t.previousAt}<${t.checkedAt}) and jsonb_typeof(${t.current})='object' and octet_length(${t.current}::text)<=8192 and (${t.previous} is null or octet_length(${t.previous}::text)<=8192)`,
      ),
    ],
  )
  .enableRLS()
// A named window belongs to a single live connection and end date.
export const dashboardPeriods = data
  .table(
    'dashboard_period',
    {
      source: uuid()
        .notNull()
        .references(() => sources.id, { onDelete: 'cascade' }),
      span: integer().notNull(),
      selection: jsonb().notNull(),
      binding: text().notNull(),
      attemptedAt: millis('attempted_at').notNull(),
      fetchedAt: millis('fetched_at'),
      lease: uuid(),
      failure: text(),
      series: jsonb(),
    },
    (t) => [
      primaryKey({ columns: [t.source, t.span, t.selection] }),
      check(
        'dashboard_period_bound',
        sql`${t.span} in (7,28,30,60,90,180,365,480) and jsonb_typeof(${t.selection})='object' and octet_length(${t.selection}::text)<=128 and ${t.binding} ~ '^[0-9a-f]{64}$' and ${t.attemptedAt}>0 and
    ((${t.fetchedAt} is null and ${t.series} is null) or (${t.fetchedAt} is not null and ${t.series} is not null and
       jsonb_typeof(${t.series})='object' and octet_length(${t.series}::text)<=524288))`,
      ),
    ],
  )
  .enableRLS()

// Cached only for a single source snapshot. No standalone visitor identifiers.
export const vitalPages = data
  .table(
    'vital_page',
    {
      source: uuid()
        .notNull()
        .references(() => sources.id, { onDelete: 'cascade' }),
      path: text().notNull(),
      fetchedAt: millis('fetched_at').notNull(),
      attemptedAt: millis('attempted_at').notNull(),
      lease: uuid(),
      result: jsonb(),
    },
    (t) => [
      primaryKey({ columns: [t.source, t.path] }),
      check(
        'vital_page_bound',
        sql`length(${t.path}) between 1 and 500 and ${t.fetchedAt}>0 and ${t.attemptedAt}>0
        and ((${t.lease} is not null and ${t.result} is null) or (${t.lease} is null and ${t.result} is not null
        and jsonb_typeof(${t.result})='object' and octet_length(${t.result}::text)<=131072))`,
      ),
    ],
  )
  .enableRLS()
export const behavior = data
  .table(
    'page_behavior',
    {
      source: uuid()
        .notNull()
        .references(() => sources.id, { onDelete: 'cascade' }),
      day: integer().notNull(),
      path: text().notNull(),
      event: text().notNull(),
      target: text().notNull(),
      count: integer().notNull().default(1),
    },
    (t) => [
      primaryKey({ columns: [t.source, t.day, t.path, t.event, t.target] }),
      check(
        'behavior_bound',
        sql`length(${t.path}) between 1 and 500 and length(${t.target})<=500 and ${t.count}>0 and ${t.event} in ('view','25','50','75','100','click','rage','dead','cell')`,
      ),
    ],
  )
  .enableRLS()
// Rate accounting survives a cache refresh and contains no search input.
export const suggestionUsage = jobs
  .table(
    'suggestion_usage',
    {
      id: uuid().primaryKey(),
      organizationId: organization(),
      actor: text().notNull(),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      index('suggestion_minute').on(t.organizationId, t.createdAt),
      index('suggestion_minute_expiry').on(t.createdAt),
    ],
  )
  .enableRLS()
export const suggestionJobs = jobs
  .table(
    'suggestion',
    {
      id: uuid().primaryKey(),
      workspaceId: workspace(),
      organizationId: organization(),
      epoch: uuid().notNull(),
      actor: text()
        .notNull()
        .references(() => users.id),
      sessionHash: text('session_hash').notNull(),
      accessStamp: text('access_stamp').notNull(),
      modulesStamp: text('modules_stamp').notNull(),
      digest: text().notNull(),
      input: jsonb(),
      output: jsonb(),
      state: text().notNull(),
      createdAt: millis('created_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
    },
    (t) => [
      check(
        'suggestion_bound',
        sql`${t.state} in ('queued','running','done','failed') and ${t.digest} ~ '^[0-9a-f]{64}$' and ${t.sessionHash} ~ '^[0-9a-f]{64}$' and ${t.expiresAt}>${t.createdAt} and (${t.input} is null or octet_length(${t.input}::text)<=2048) and (${t.output} is null or octet_length(${t.output}::text)<=131072)`,
      ),
      unique('suggestion_request').on(t.workspaceId, t.digest),
      index('suggestion_expiry').on(t.expiresAt),
      index('suggestion_rate').on(t.organizationId, t.createdAt),
    ],
  )
  .enableRLS()
export const googleAccounts = app
  .table(
    'google_account',
    {
      id: uuid().primaryKey(),
      organizationId: organization(),
      epoch: uuid().notNull(),
      incarnation: uuid().notNull().defaultRandom(),
      userId: text('user_id')
        .notNull()
        .references(() => users.id),
      provider: text().notNull(),
      label: text().notNull(),
      shared: boolean().notNull(),
      sealed: text().notNull(),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      check(
        'google_account_bound',
        sql`${t.provider} in ('gsc','ga4') and length(${t.label}) between 1 and 100 and length(${t.sealed}) between 48 and 32768`,
      ),
      index('google_account_list').on(t.organizationId, t.provider, t.epoch, t.userId),
    ],
  )
  .enableRLS()
export const googleRequests = app
  .table(
    'google_request',
    {
      digest: text().primaryKey(),
      claimed: boolean().notNull().default(false),
      modulesStamp: text('modules_stamp').notNull().default(''),
      workspaceId: workspace(),
      organizationId: organization(),
      epoch: uuid().notNull(),
      userId: text('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      sessionHash: text('session_hash').notNull(),
      accessStamp: text('access_stamp').notNull(),
      provider: text().notNull(),
      label: text().notNull(),
      shared: boolean().notNull(),
      expiresAt: millis('expires_at').notNull(),
    },
    (t) => [
      check(
        'google_request_bound',
        sql`${t.provider} in ('gsc','ga4') and length(${t.label}) between 1 and 100 and ${t.digest} ~ '^[0-9a-f]{64}$' and ${t.sessionHash} ~ '^[0-9a-f]{64}$' and ${t.accessStamp} ~ '^[0-9a-f]{64}$'`,
      ),
      index('google_request_expiry').on(t.expiresAt),
    ],
  )
  .enableRLS()
export const googleBindings = data
  .table(
    'google_binding',
    {
      source: uuid()
        .primaryKey()
        .references(() => sources.id, { onDelete: 'cascade' }),
      account: uuid()
        .notNull()
        .references(() => googleAccounts.id),
    },
    (t) => [index('google_bound_sources').on(t.account)],
  )
  .enableRLS()
export const documents = data
  .table(
    'document',
    {
      workspaceId: workspace(),
      id: uuid().notNull(),
      kind: text().notNull(),
      title: text().notNull(),
      body: jsonb().notNull(),
      authorIncarnation: uuid('author_incarnation'),
      fingerprint: text().notNull(),
      createdAt: millis('created_at').notNull(),
      updatedAt: millis('updated_at').notNull(),
      version: integer().notNull().default(0),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.id] }),
      check(
        'document_bound',
        sql`length(${t.title}) between 1 and 200 and ${t.version}>=0 and ${t.fingerprint} ~ '^[0-9a-f]{64}$' and jsonb_typeof(${t.body})='object' and ${t.body}->>'kind'=${t.kind} and octet_length(${t.body}::text)<=3145728`,
      ),
      index('document_by_kind').on(t.workspaceId, t.kind, t.updatedAt, t.id),
    ],
  )
  .enableRLS()
export const visibilityPlans = data
  .table(
    'visibility_plan',
    {
      workspaceId: workspace(),
      prompt: uuid().notNull(),
      version: uuid().notNull().defaultRandom(),
      actor: text()
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      authority: text().notNull(),
      profile: text().notNull(),
      model: text().notNull(),
      intervalDays: integer('interval_days').notNull(),
      remaining: integer().notNull(),
      nextAt: millis('next_at'),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.prompt] }),
      foreignKey({
        name: 'visibility_prompt',
        columns: [t.workspaceId, t.prompt],
        foreignColumns: [documents.workspaceId, documents.id],
      }).onDelete('cascade'),
      index('visibility_due').on(t.nextAt),
      check(
        'visibility_plan_bound',
        sql`${t.intervalDays} in (1,7) and ${t.remaining} between 0 and 30 and (${t.remaining}=0)=(${t.nextAt} is null) and length(${t.model}) between 1 and 100 and ${t.authority} ~ '^[0-9a-f]{64}$' and ${t.profile} ~ '^[0-9a-f]{64}$'`,
      ),
    ],
  )
  .enableRLS()
// A dispatch uses a slot even if the answer is invalid or the prompt is later
// erased. Keep no input, generated text or source URLs in the attempt ledger.
export const visibilityRuns = data
  .table(
    'visibility_run',
    {
      id: uuid().primaryKey().defaultRandom(),
      workspaceId: workspace(),
      prompt: uuid().notNull(),
      request: uuid(),
      plan: uuid(),
      actor: text().notNull(),
      authority: text().notNull(),
      profile: text().notNull(),
      model: text().notNull(),
      startedAt: millis('started_at').notNull(),
      finishedAt: millis('finished_at'),
      failure: text(),
    },
    (t) => [
      unique('visibility_request').on(t.workspaceId, t.request),
      index('visibility_usage').on(t.startedAt),
      index('visibility_history').on(t.workspaceId, t.prompt, t.startedAt),
      check(
        'visibility_run_bound',
        sql`(${t.request} is null)<>(${t.plan} is null) and length(${t.model}) between 1 and 100 and ${t.authority} ~ '^[0-9a-f]{64}$' and ${t.profile} ~ '^[0-9a-f]{64}$' and (${t.failure} is null or (${t.finishedAt} is not null and ${t.failure} in ('unavailable','invalid','interrupted','revoked')))`,
      ),
    ],
  )
  .enableRLS()
export const reportReleases = app
  .table(
    'report_release',
    {
      workspaceId: workspace(),
      documentId: uuid('document_id').notNull(),
      organizationId: organization(),
      customerId: uuid('customer_id').notNull(),
      accessRevision: integer('access_revision').notNull(),
      revision: integer().notNull(),
      actor: text().notNull(),
      at: millis('at').notNull(),
      epoch: uuid().notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.documentId] }),
      foreignKey({
        name: 'released_document',
        columns: [t.workspaceId, t.documentId],
        foreignColumns: [documents.workspaceId, documents.id],
      }).onDelete('cascade'),
      index('active_reports').on(t.organizationId, t.at),
    ],
  )
  .enableRLS()
export const keywords = data
  .table(
    'keyword',
    {
      workspaceId: workspace(),
      id: uuid().defaultRandom().notNull(),
      phrase: text().notNull(),
      normalized: text().notNull(),
      topic: text(),
      source: text().notNull(),
      market: text().notNull(),
      language: text().notNull(),
      device: text().notNull(),
      location: text().notNull(),
      engine: text().notNull(),
      lists: text().array().notNull(),
      tracked: boolean().notNull(),
      version: integer().notNull().default(0),
      createdAt: millis('created_at').notNull(),
      updatedAt: millis('updated_at').notNull(),
      adoptedAt: millis('adopted_at'),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.id] }),
      unique('keyword_identity').on(
        t.workspaceId,
        t.normalized,
        t.market,
        t.language,
        t.device,
        t.location,
        t.engine,
      ),
      check(
        'keyword_values',
        sql`length(${t.phrase}) between 1 and 180 and length(${t.normalized}) between 1 and 512 and ${t.source} in ('csv','manual','autocomplete','search_console','audit','domains','ideas') and (${t.adoptedAt} is not null or ${t.source} in ('csv','manual')) and ${t.market} ~ '^[A-Z]{2}$' and ${t.language} in ('de','en') and ${t.device} in ('mobile','desktop') and ${t.engine}='google' and length(${t.location})<=64 and cardinality(${t.lists})<=20`,
      ),
    ],
  )
  .enableRLS()
export const readings = data
  .table(
    'keyword_reading',
    {
      workspaceId: workspace(),
      keywordId: uuid('keyword_id').notNull(),
      orderId: uuid('order_id').references(() => keywordOrders.id),
      profile: text().notNull().default(''),
      kind: text().notNull(),
      observedAt: millis('observed_at').notNull(),
      source: text().notNull(),
      value: jsonb().notNull(),
      position: integer(),
      absolute: integer(),
      landing: text(),
      depth: integer(),
    },
    (t) => [
      primaryKey({
        name: 'keyword_reading_profile_pk',
        columns: [t.workspaceId, t.keywordId, t.kind, t.observedAt, t.profile],
      }),
      check(
        'reading_profile_format',
        sql`${t.profile}='' or (${t.source}='provider' and ${t.profile} ~ '^[0-9a-f]{64}$')`,
      ),
      foreignKey({
        columns: [t.workspaceId, t.keywordId],
        name: 'reading_keyword_fk',
        foreignColumns: [keywords.workspaceId, keywords.id],
      }).onDelete('cascade'),
      check(
        'reading_values',
        sql`${t.kind} in ('serp','metrics') and ((${t.source} in ('file','manual') and ${t.orderId} is null) or (${t.source}='provider' and ${t.orderId} is not null)) and jsonb_typeof(${t.value})='object' and octet_length(${t.value}::text)<=524288 and ((${t.kind}='serp')=(${t.depth} is not null)) and ${t.depth} between 1 and 100 and ${t.position} between 1 and ${t.depth} and ${t.absolute} between ${t.position} and 250`,
      ),
    ],
  )
  .enableRLS()
export const localImports = data
  .table('local_import', {
    workspaceId: workspace(),
    operationId: operation().primaryKey(),
    result: jsonb().notNull(),
    expiresAt: millis('expires_at').notNull(),
  })
  .enableRLS()
export const memberships = app.table(
  'membership',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    organizationId: organization(),
    role: text().notNull(),
    scope: text().notNull(),
    level: text().notNull(),
    billing: boolean().notNull().default(false),
    active: boolean().notNull().default(true),
    revision: integer().notNull().default(1),
    incarnation: uuid().notNull().defaultRandom(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.organizationId] }),
    index('membership_roster')
      .on(t.organizationId, t.userId)
      .where(sql`${t.active}`),
    check('customer_without_billing', sql`${t.level}<>'customer' or not ${t.billing}`),
    check('role_kind', sql`${t.role} in ('owner','admin','member')`),
    check('scope_kind', sql`${t.scope} in ('all','customer','site','none')`),
    check('access_level', sql`${t.level} in ('manage','edit','read','customer')`),
  ],
)
export const invitations = app
  .table(
    'invitation',
    {
      id: uuid().primaryKey(),
      organizationId: organization(),
      epoch: uuid().notNull(),
      issuer: text()
        .notNull()
        .references(() => users.id),
      issuerStamp: text('issuer_stamp').notNull(),
      tokenHash: text('token_hash').notNull().unique(),
      email: text().notNull(),
      permission: jsonb().notNull(),
      createdAt: millis('created_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
    },
    (t) => [
      unique('one_invite').on(t.organizationId, t.email),
      index('invitation_expiry').on(t.expiresAt),
      check(
        'invitation_shape',
        sql`${t.email}=lower(${t.email}) and length(${t.email}) between 3 and 254 and ${t.tokenHash} ~ '^[0-9a-f]{64}$' and ${t.expiresAt}>${t.createdAt} and octet_length(${t.permission}::text)<=8192`,
      ),
    ],
  )
  .enableRLS()
// A destination creates a one-time code. The source binds it to one website
// before the destination can accept. Completed or cancelled offers leave only
// the two organizations' activity entries, never a reusable transfer token.
export const siteTransfers = app
  .table(
    'site_transfer',
    {
      id: uuid().primaryKey().defaultRandom(),
      epoch: uuid().notNull(),
      target: uuid()
        .notNull()
        .references(() => organizations.id),
      recipient: text().notNull(),
      targetStamp: text('target_stamp').notNull(),
      tokenHash: text('token_hash').unique(),
      createdAt: millis('created_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      source: uuid().references(() => organizations.id),
      sender: text(),
      sourceStamp: text('source_stamp'),
      workspaceId: uuid('workspace_id')
        .unique()
        .references(() => workspaces.id),
      siteRevision: integer('site_revision'),
      offeredAt: millis('offered_at'),
      targetName: text('target_name'),
      sourceName: text('source_name'),
      inventory: jsonb(),
    },
    (t) => [
      uniqueIndex('transfer_code')
        .on(t.target)
        .where(sql`${t.tokenHash} is not null`),
      index('incoming_transfers').on(t.target, t.expiresAt),
      index('outgoing_transfers').on(t.source, t.expiresAt),
      check(
        'transfer_inventory',
        sql`${t.inventory} is null or (${t.tokenHash} is null and jsonb_typeof(${t.inventory})='object' and octet_length(${t.inventory}::text)<=2048)`,
      ),
      check(
        'transfer_time',
        sql`${t.expiresAt}>${t.createdAt} and (${t.offeredAt} is null or ${t.offeredAt}<${t.expiresAt})`,
      ),
      check(
        'transfer_pair',
        sql`${t.source}<>${t.target} and (${t.tokenHash} is null or ${t.tokenHash} ~ '^[0-9a-f]{64}$') and num_nonnulls(${t.source},${t.sender},${t.sourceStamp},${t.workspaceId},${t.siteRevision},${t.offeredAt},${t.targetName},${t.sourceName})=case when ${t.tokenHash} is null then 8 else 0 end`,
      ),
    ],
  )
  .enableRLS()
export const organizationEvents = app
  .table(
    'organization_event',
    {
      id: uuid().primaryKey().defaultRandom(),
      organizationId: organization(),
      at: millis('at').notNull(),
      action: text().notNull(),
      actor: text().notNull(),
      subject: text(),
      target: text(),
      before: text(),
      after: text(),
    },
    (t) => [
      index('organization_history').on(t.organizationId, t.at.desc(), t.id),
      index('member_activity').on(t.organizationId, t.actor, t.at.desc()),
    ],
  )
  .enableRLS()
export const assignments = app.table(
  'assignment',
  {
    userId: text('user_id').notNull(),
    organizationId: organization(),
    target: uuid().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.organizationId, t.target] }),
    foreignKey({
      columns: [t.userId, t.organizationId],
      foreignColumns: [memberships.userId, memberships.organizationId],
    }),
  ],
)
export const grants = app.table(
  'access_grant',
  {
    id: uuid().primaryKey(),
    userId: text('user_id').notNull(),
    workspaceId: workspace(),
    organizationId: organization(),
    kind: text().notNull(),
    client: text().notNull(),
    resource: text().notNull(),
    scope: text().notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    requestId: uuid('request_id'),
    epoch: uuid().notNull(),
    expiresAt: instant('expires_at').notNull(),
    revoked: boolean().notNull().default(false),
    maximumCents: money('maximum_cents'),
  },
  (t) => [
    foreignKey({
      columns: [t.userId, t.organizationId],
      foreignColumns: [memberships.userId, memberships.organizationId],
    }),
    unique().on(t.userId, t.workspaceId, t.requestId),
    check('credential_kind', sql`${t.kind} in ('mcp','api')`),
    check('read_only', sql`${t.scope}='audit:read' and ${t.maximumCents}=0`),
  ],
)
// Only the creation of a new, explicitly approved reader can add this permission.
export const marketReaders = app
  .table('market_reader', {
    grantId: uuid('grant_id')
      .primaryKey()
      .references(() => grants.id, { onDelete: 'cascade' }),
  })
  .enableRLS()
// Retain the approved source identity even after a disconnect. A replacement
// must never inherit an existing permission or be blocked by a foreign key.
export const measurementReaders = app
  .table(
    'measurement_reader',
    {
      grantId: uuid('grant_id')
        .notNull()
        .references(() => grants.id, { onDelete: 'cascade' }),
      feature: text().notNull(),
      source: uuid(),
    },
    (t) => [
      primaryKey({ columns: [t.grantId, t.feature] }),
      check(
        'approved_measurement',
        sql`(${t.feature} in ('googleSearch','monitoring') and ${t.source} is not null) or (${t.feature} in ('visibility','content') and ${t.source} is null)`,
      ),
    ],
  )
  .enableRLS()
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
        sql`${t.kind} in ('opening','paid','gift','hold','release','reverse','reinstate','reserve','capture','return','expire')`,
      ),
      check(
        'ledger_event_source',
        sql`(${t.source} is null)=(${t.sourceId} is null) and ${t.source} in ('audit','keyword','connect','market') and (${t.kind} in ('reserve','capture','return'))=(${t.source} is not null)`,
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
        sql`${t.debit} in ('source','available','reserved','blocked','reversed','debt')`,
      ),
      check(
        'ledger_transfer_credit',
        sql`${t.credit} in ('available','reserved','blocked','consumed','reversed','expired','debt')`,
      ),
    ],
  )
  .enableRLS()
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
        'public_https_lifetime',
        sql`${t.version}>0 and ${t.origin} ~ '^https://[a-z0-9.-]+[.][a-z0-9-]+$' and ${t.expiresAt}>${t.approvedAt}
          and (${t.cadence} is null or (${t.cadence} in ('hourly','daily','weekly') and ${t.lease} is null))
          and ${t.expiresAt}-${t.approvedAt}<=case ${t.cadence} when 'weekly' then 2419200000 when 'daily' then 604800000 else 86400000 end`,
      ),
      check('public_https_lease', sql`num_nonnulls(${t.lease},${t.leaseUntil},${t.request}) in (0,3)`),
      check(
        'public_https_method',
        sql`num_nonnulls(${t.sourceId},${t.fileDigest})=1 and ${t.fileDigest} ~ '^[0-9a-f]{64}$' and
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
    },
    (t) => [
      unique().on(t.workspaceId, t.id, t.resultId),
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
export const limits = billing.table(
  'budget',
  {
    id: uuid().primaryKey(),
    kind: text().notNull(),
    subject: text().notNull(),
    unit: text().notNull(),
    period: text().notNull(),
    maximum: integer().notNull(),
  },
  (t) => [
    unique().on(t.kind, t.subject, t.unit, t.period),
    check('budget_unit', sql`${t.unit} in ('cents','jobs','pages')`),
    check('budget_period', sql`${t.period} in ('daily','monthly','lifetime','parallel')`),
    check('budget_nonnegative', sql`${t.maximum}>=0`),
    check(
      'budget_kind',
      sql`${t.kind} in ('installation','person','organization','customer','workspace','host')`,
    ),
  ],
)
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
      alerted: boolean().notNull().default(false),
      settledAt: millis('settled_at'),
      charged: integer(),
      delivered: integer().notNull().default(0),
      reducedUrls: boolean('reduced_urls').notNull().default(false),
    },
    (t) => [
      unique('campaign_slot').on(t.campaignId, t.scheduledAt),
      check(
        'keyword_consent',
        sql`(${t.sessionHash} is null)=(${t.campaignId} is not null) and (${t.campaignId} is null)=(${t.campaignConsent} is null) and (${t.campaignId} is null)=(${t.scheduledAt} is null)`,
      ),
      index('keyword_order_history').on(t.workspaceId, t.createdAt.desc(), t.id),
      index('keyword_order_due')
        .on(t.nextCheckAt)
        .where(sql`${t.settledAt} is null`),
      index('keyword_order_expiry')
        .on(t.expiresAt)
        .where(sql`${t.state}='quoted'`),
      index('keyword_order_risk').on(t.scopeKey, t.acceptedAt),
      check(
        'keyword_order_state',
        sql`${t.state} in ('quoted','queued','running','waiting','acceptance_unknown','completed','partial','blocked','failed','unresolved')`,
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
        sql`(${t.settledAt} is null)=(${t.charged} is null) and (${t.settledAt} is not null)=(${t.state} in ('completed','partial','blocked','failed','unresolved')) and (${t.sentAt} is null)=(${t.tags} is null)`,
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
        .where(sql`${t.state} in ('queued','checking','unresolved')`),
      check(
        'market_phase',
        sql`${t.kind} in ('domainSnapshot','marketLinks') and ${t.state} in ('quoted','queued','checking','complete','failed','unresolved') and (${t.acceptedAt} is null)=(${t.state}='quoted')`,
      ),
      check(
        'market_range',
        sql`${t.price} between 1 and 1000000 and ${t.priceVersion}>0 and ${t.expiresAt}>${t.createdAt} and ${t.charged} between 0 and ${t.price} and ${t.generation}>=0`,
      ),
      check(
        'market_final',
        sql`(${t.settledAt} is null)=(${t.charged} is null) and (${t.settledAt} is not null)=(${t.state} in ('complete','failed','unresolved')) and (${t.documentId} is not null)=(${t.state}='complete')`,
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
    },
    (t) => [
      check('connect_side', sql`${t.side} in ('cloud','local')`),
      check('connect_key', sql`${t.keyHash} ~ '^[0-9a-f]{64}$'`),
      check(
        'connect_limits',
        sql`${t.priceVersion}>0 and ${t.dailyLimit}>0 and ${t.issuedAt}>0 and ${t.expiresAt}>${t.issuedAt}`,
      ),
      index('connect_payer').on(t.organizationId, t.side, t.issuedAt),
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
      maximum: integer().notNull(),
      exposure: integer().notNull(),
      sentAt: millis('sent_at').notNull(),
      settledAt: millis('settled_at'),
      charged: integer(),
      state: text().notNull(),
      receipt: jsonb(),
      result: jsonb(),
    },
    (t) => [
      unique('connect_request').on(t.grantId, t.operationId),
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
        sql`${t.generation}>0 and ${t.savedAt}>0 and jsonb_typeof(${t.details})='object' and octet_length(${t.details}::text)<=4194304`,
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
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.id] }),
      unique().on(t.workspaceId, t.normalization, t.path),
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
      issues: text().array().$type<Rule[]>().notNull(),
      incoming: integer().notNull().default(0),
      outgoing: integer().notNull().default(0),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.auditId, t.ordinal] }),
      unique().on(t.workspaceId, t.auditId, t.urlId),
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
      check('page_status', sql`${t.status}=200 or ${t.status} between 400 and 599`),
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
      assignee: uuid(),
      approvedBy: uuid('approved_by'),
      approvedAt: millis('approved_at'),
      decision: text().$type<'applied' | 'declined'>(),
      decidedAt: millis('decided_at'),
      decidedBy: text('decided_by'),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.id] }),
      unique().on(t.workspaceId, t.fingerprint),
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
        sql`${t.source} in ('ranking','gap','link','market','spam') and (${t.source}='ranking')=(${t.keywordId} is not null) and (${t.source} in ('ranking','market','spam'))=(${t.documentId} is null) and ${t.baseline}=(${t.outcome}='baseline') and ${t.outcome} in ('baseline','improved','unchanged','worse') and ${t.checkedAt} < ${t.expiresAt} and jsonb_typeof(${t.snapshot})='object' and ${t.snapshot}->>'source'=${t.source} and octet_length(${t.snapshot}::text)<=4096`,
      ),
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
      tax: integer().notNull(),
      gross: integer().notNull(),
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
    },
    (t) => [
      unique('checkout_request').on(t.organizationId, t.beneficiary, t.requestId),
      unique('checkout_payment').on(t.provider, t.mode, t.account, t.paymentId),
      index('checkout_list').on(t.organizationId, t.createdAt, t.id),
      check(
        'checkout_terms',
        sql`${t.currency}='EUR' and ${t.net}>0 and ${t.tax}>=0 and ${t.net}+${t.tax}=${t.gross} and ${t.expiresAt}>${t.createdAt} and ${t.priceVersion}>0`,
      ),
      check(
        'checkout_paid',
        sql`(${t.paymentId} is null)=(${t.paidAt} is null) and (${t.paidAt} is null)=(${t.fee} is null) and ${t.fee} between 0 and ${t.gross}`,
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
