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
  check,
  foreignKey,
} from 'drizzle-orm/pg-core'
import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { data, workspace, organization, millis, users, jobs, app } from './tenant-schema.ts'
import { keywordOrders } from './purchase-schema.ts'
import { operation } from './audit-schema.ts'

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
export const oauthChecks = app
  .table('oauth_check', {
    step: text().primaryKey(),
    epoch: uuid().notNull(),
    revision: text().notNull(),
    requestHash: text('request_hash'),
    reason: text(),
    checkedAt: millis('checked_at').notNull(),
  })
  .enableRLS()
export const googleReleases = app
  .table('google_release', {
    fingerprint: text().primaryKey(),
    epoch: uuid().notNull(),
    sealed: text().notNull(),
    context: jsonb().notNull(),
    due: millis('due').notNull(),
    expiresAt: millis('expires_at').notNull(),
  })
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
      clientId: text('client_id'),
      clientCheckedAt: millis('client_checked_at'),
      pairId: uuid('pair_id'),
      grantHash: text('grant_hash'),
      sealed: text().notNull(),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      check(
        'google_account_bound',
        sql`${t.provider} in ('gsc','ga4','bing') and length(${t.label}) between 1 and 100 and length(${t.sealed}) between 48 and 32768`,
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
      renews: uuid().references(() => googleAccounts.id, { onDelete: 'cascade' }),
      paired: boolean().notNull().default(false),
      peer: uuid().references(() => googleAccounts.id, { onDelete: 'cascade' }),
    },
    (t) => [
      check(
        'google_request_bound',
        sql`${t.provider} in ('gsc','ga4','bing') and length(${t.label}) between 1 and 100 and ${t.digest} ~ '^[0-9a-f]{64}$' and ${t.sessionHash} ~ '^[0-9a-f]{64}$' and ${t.accessStamp} ~ '^[0-9a-f]{64}$'`,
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
const visibilityProviders = sql`('openai','gemini','perplexity','anthropic','openrouter','google_ai_overview','google_ai_mode','local')`
// Answers of the apps belong to a run over many questions. Single plans never have them.
const visibilityRunProviders = sql`('openai','gemini','perplexity','anthropic','openrouter','google_ai_overview','google_ai_mode','chatgpt_app','gemini_app','local')`
const visibilityPricing = () => ({
  provider: text().$type<VisibilityProvider>().notNull().default('local'),
  maximumCents: integer('maximum_cents').notNull().default(0),
  priceVersion: integer('price_version'),
})

export const visibilityPlans = data
  .table(
    'visibility_plan',
    {
      workspaceId: workspace(),
      prompt: uuid().notNull(),
      ...visibilityPricing(),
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
      primaryKey({ name: 'visibility_plan_pk', columns: [t.workspaceId, t.prompt, t.provider] }),
      foreignKey({
        name: 'visibility_prompt',
        columns: [t.workspaceId, t.prompt],
        foreignColumns: [documents.workspaceId, documents.id],
      }).onDelete('cascade'),
      index('visibility_due').on(t.nextAt),
      check(
        'visibility_plan_bound',
        sql`${t.provider} in ${visibilityProviders}
          and ${t.intervalDays} in (1,7) and ${t.remaining} between 0 and 30 and (${t.remaining}=0)=(${t.nextAt} is null)
          and length(${t.model}) between 1 and 100 and ${t.maximumCents} between 0 and 1000000
          and (${t.priceVersion} is null or ${t.priceVersion}>0) and (${t.provider}<>'local' or ${t.maximumCents}=0)
          and ${t.authority} ~ '^[0-9a-f]{64}$' and ${t.profile} ~ '^[0-9a-f]{64}$'`,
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
      customerId: uuid('customer_id'),
      workspaceId: workspace(),
      prompt: uuid().notNull(),
      request: uuid(),
      plan: uuid(),
      actor: text().notNull(),
      authority: text().notNull(),
      profile: text().notNull(),
      queryHash: text('query_hash'),
      accountHash: text('account_hash'),
      model: text().notNull(),
      ...visibilityPricing(),
      chargedCents: integer('charged_cents'),
      startedAt: millis('started_at').notNull(),
      finishedAt: millis('finished_at'),
      failure: text(),
    },
    (t) => [
      unique('visibility_request').on(t.workspaceId, t.request),
      index('visibility_usage').on(t.startedAt),
      index('visibility_history').on(t.workspaceId, t.prompt, t.startedAt),
      check('visibility_run_account', sql`${t.accountHash} ~ '^[0-9a-f]{64}$'`),
      check(
        'visibility_run_bound',
        sql`(${t.request} is null)<>(${t.plan} is null) and ${t.provider} in ${visibilityRunProviders}
          and (${t.provider} not in ('chatgpt_app','gemini_app') or ${t.plan} is not null)
          and length(${t.model}) between 1 and 100 and ${t.authority} ~ '^[0-9a-f]{64}$' and ${t.profile} ~ '^[0-9a-f]{64}$'
          and ${t.maximumCents} between 0 and 1000000 and (${t.chargedCents} is null or ${t.chargedCents} between 0 and ${t.maximumCents})
          and (${t.priceVersion} is null or ${t.priceVersion}>0)
          and (${t.failure} is null or (${t.finishedAt} is not null and ${t.failure} in ('unavailable','invalid','interrupted','revoked','unresolved','empty','balance','access','provider_limit','busy')))`,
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
export const reportAnswers = app
  .table(
    'report_answer',
    {
      id: uuid().primaryKey().defaultRandom(),
      organizationId: organization(),
      workspaceId: workspace(),
      documentId: uuid('document_id').notNull(),
      revision: integer().notNull(),
      releaseKey: text('release_key').notNull(),
      userId: text('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      kind: text().notNull(),
      slot: integer().notNull(),
      question: text(),
      at: millis('at').notNull(),
      seen: uuid()
        .array()
        .notNull()
        .default(sql`'{}'::uuid[]`),
    },
    (t) => [
      foreignKey({
        name: 'answered_document',
        columns: [t.workspaceId, t.documentId],
        foreignColumns: [documents.workspaceId, documents.id],
      }).onDelete('cascade'),
      unique('report_answer_slot').on(
        t.organizationId,
        t.workspaceId,
        t.documentId,
        t.revision,
        t.userId,
        t.slot,
      ),
      index('report_answer_recent').on(t.workspaceId, t.at),
      check(
        'report_answer_content',
        sql`(${t.kind}='approve' and ${t.slot}=0 and ${t.question} is null) or (${t.kind}='question' and ${t.slot} between 1 and 3 and ${t.question} is not null and length(${t.question}) between 1 and 1000 and ${t.question} ~ '[^[:space:]]')`,
      ),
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
        sql`length(${t.phrase}) between 1 and 180 and length(${t.normalized}) between 1 and 512 and ${t.source} in ('csv','manual','autocomplete','search_console','audit','domains','ideas','ai_answers') and (${t.adoptedAt} is not null or ${t.source} in ('csv','manual')) and ${t.market} ~ '^[A-Z]{2}$' and ${t.language} in ('de','en') and ${t.device} in ('mobile','desktop') and ${t.engine}='google' and length(${t.location})<=64 and cardinality(${t.lists})<=20`,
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
      fetchedAt: millis('fetched_at'),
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

// Only the foreign key target. provider_settings.sql owns the parent.
const providerSetting = app.table('provider_setting', { kind: text().primaryKey() })
export const providerModelList = app
  .table(
    'provider_model_list',
    {
      kind: text()
        .primaryKey()
        .references(() => providerSetting.kind, { onDelete: 'cascade' }),
      grantId: uuid('grant_id').notNull(),
      version: integer().notNull(),
      fetchedAt: millis('fetched_at'),
      attemptedAt: millis('attempted_at').notNull(),
      nextAt: millis('next_at').notNull(),
      problem: text(),
      models: jsonb().notNull(),
    },
    (t) => [
      check(
        'provider_model_kind',
        sql`${t.kind} in ('openai','gemini','anthropic','perplexity','openrouter')`,
      ),
      check('provider_model_problem', sql`${t.problem} in ('auth','invalid','unavailable')`),
      check(
        'provider_model_size',
        sql`jsonb_typeof(${t.models})='array' and jsonb_array_length(${t.models})<=128 and octet_length(${t.models}::text)<=262144`,
      ),
    ],
  )
  .enableRLS()
