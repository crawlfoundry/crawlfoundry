import { sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import { data, jobs, millis, workspaces } from './tenant-schema.ts'

const scope = () => ({
  workspaceId: uuid('workspace_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
})
const reason = sql`reason in ('no_results','too_few_pages','supplier','provider_balance','provider_access','provider_limit','provider_busy','model_unavailable','model_price','limit','balance','stopped','timeout','model_unusable','operator')`

export const contentComparisons = data
  .table(
    'content_comparison',
    {
      ...scope(),
      id: uuid().primaryKey().defaultRandom(),
      number: integer().notNull(),
      customerId: uuid('customer_id').notNull(),
      request: uuid().notNull(),
      createdBy: text('created_by').notNull(),
      actor: text().notNull(),
      stamp: text().notNull(),
      buyerHash: text('buyer_hash').notNull(),
      grantId: uuid('grant_id'),
      epoch: uuid().notNull(),
      generation: uuid().notNull(),
      leaseUntil: millis('lease_until'),
      startedAt: millis('started_at').notNull(),
      phrase: text().notNull(),
      phraseKey: text('phrase_key').notNull(),
      market: text().notNull(),
      language: text().notNull(),
      device: text().notNull(),
      location: text(),
      assistants: jsonb().notNull(),
      ownChoice: text('own_choice'),
      own: jsonb(),
      state: text().notNull(),
      reason: text(),
      method: text().notNull(),
      result: jsonb(),
      entries: jsonb().notNull().default({}),
      createdAt: millis('created_at').notNull(),
      finishedAt: millis('finished_at'),
      expiresAt: millis('expires_at').notNull(),
      removedAt: millis('removed_at'),
    },
    (t) => [
      foreignKey({
        name: 'comparison_site',
        columns: [t.workspaceId],
        foreignColumns: [workspaces.id],
      }).onDelete('cascade'),
      unique('comparison_scope').on(t.workspaceId, t.organizationId, t.id),
      unique('comparison_number').on(t.workspaceId, t.number),
      unique('comparison_request').on(t.workspaceId, t.request),
      index('comparison_expiry').on(t.expiresAt),
      index('comparison_pending')
        .on(t.startedAt)
        .where(sql`finished_at is null`),
      index('comparison_search').on(t.workspaceId, t.phraseKey, t.createdAt),
      check('comparison_reason', reason),
      check(
        'comparison_bounds',
        sql`number>0 and length(phrase) between 1 and 400
    and length(phrase_key) between 1 and 512 and market ~ '^[A-Z]{2}$' and language in ('de','en')
    and device in ('desktop','mobile') and length(location)<=64 and length(own_choice)<=4096
    and jsonb_typeof(assistants)='array' and jsonb_array_length(assistants)<=6
    and assistants <@ '["openai","gemini","perplexity","anthropic","openrouter","google_ai_overview","local"]'::jsonb
    and method in ('model','words') and state in ('queued','asking','reading','matching','ready','partial','stopped','failed')
    and (finished_at is null)=(state in ('queued','asking','reading','matching'))
    and (state<>'failed' or reason is not null) and (state not in ('ready','partial') or result is not null)
    and (result is null or (result @> '{"version":1}'::jsonb and octet_length(result::text)<=262144))
    and (own is null or (jsonb_typeof(own)='object' and octet_length(own::text)<=65536))
    and jsonb_typeof(entries)='object' and octet_length(entries::text)<=65536
    and expires_at between created_at+1 and created_at+7776000000`,
      ),
    ],
  )
  .enableRLS()

const child = () => ({ ...scope(), comparisonId: uuid('comparison_id').notNull() })
const parent = (
  name: string,
  t: { workspaceId: AnyPgColumn; organizationId: AnyPgColumn; comparisonId: AnyPgColumn },
) =>
  foreignKey({
    name,
    columns: [t.workspaceId, t.organizationId, t.comparisonId],
    foreignColumns: [
      contentComparisons.workspaceId,
      contentComparisons.organizationId,
      contentComparisons.id,
    ],
  }).onDelete('cascade')

export const contentComparisonParts = jobs
  .table(
    'content_comparison_part',
    {
      ...child(),
      operationId: uuid('operation_id').primaryKey(),
      request: uuid().notNull(),
      inputHash: text('input_hash').notNull(),
      actor: text().notNull(),
      kind: text().notNull(),
      provider: text(),
      orderRef: uuid('order_ref'),
      sourceId: uuid('source_id'),
      sourceVersion: integer('source_version'),
      current: boolean().notNull().default(true),
      state: text().notNull(),
      reason: text(),
    },
    (t) => [
      parent('comparison_part_run', t),
      index('comparison_parts').on(t.workspaceId, t.comparisonId),
      index('comparison_action').on(t.workspaceId, t.request),
      index('comparison_order').on(t.orderRef),
      check('comparison_part_reason', reason),
      check(
        'comparison_part_bounds',
        sql`kind in ('serp','answer','text') and (kind='answer')=(provider is not null)
    and provider in ('openai','gemini','perplexity','anthropic','openrouter','google_ai_overview','local')
    and state in ('stored','waiting','ready','failed','unknown','skipped')
    and (state not in ('waiting','unknown') or order_ref is not null)
    and (state<>'failed' or reason is not null)
    and (state not in ('stored','ready') or kind='text' or source_id is not null)`,
      ),
    ],
  )
  .enableRLS()

export const contentComparisonPages = jobs
  .table(
    'content_comparison_page',
    {
      ...child(),
      id: uuid().primaryKey().defaultRandom(),
      url: text().notNull(),
      urlKey: text('url_key').notNull(),
      host: text().notNull(),
      role: text().notNull(),
      place: integer(),
      state: text().notNull(),
      attempts: integer().notNull().default(0),
      leaseUntil: millis('lease_until'),
      reason: text(),
      whole: boolean().notNull().default(false),
      facts: jsonb(),
      passages: jsonb(),
      readAt: millis('read_at'),
    },
    (t) => [
      parent('comparison_page_run', t),
      unique('comparison_url').on(t.comparisonId, t.urlKey),
      index('comparison_passages')
        .on(t.readAt)
        .where(sql`passages is not null`),
      check(
        'comparison_page_reason',
        sql`reason in ('blocked','robots','opt_out','not_html','too_large','timeout','status','empty')`,
      ),
      check(
        'comparison_page_bounds',
        sql`length(url) between 1 and 4096 and length(url_key) between 1 and 512
    and length(host) between 1 and 253 and role in ('result','cited','own') and place between 1 and 10
    and state in ('waiting','reading','ready','failed','skipped') and attempts between 0 and 3
    and (state='reading')=(lease_until is not null) and (not whole or state='ready')
    and (state<>'failed' or reason is not null)
    and (facts is null or (jsonb_typeof(facts)='object' and octet_length(facts::text)<=65536))
    and (passages is null or (read_at is not null and jsonb_typeof(passages)='array' and octet_length(passages::text)<=1048576))`,
      ),
    ],
  )
  .enableRLS()

export const comparisonPurchases = jobs
  .table(
    'comparison_purchase',
    {
      id: uuid().primaryKey(),
      ...scope(),
      actor: text().notNull(),
      buyer: text().notNull(),
      stamp: text().notNull(),
      epoch: uuid().notNull(),
      expiresAt: millis('expires_at').notNull(),
      offer: jsonb(),
      request: uuid(),
      run: uuid(),
      ref: uuid(),
      plan: jsonb(),
      calls: jsonb().notNull().default({}),
      pending: jsonb(),
      sentAt: millis('sent_at'),
      ended: text(),
    },
    (p) => [
      index('comparison_purchase_run').on(p.workspaceId, p.run),
      index('comparison_purchase_expiry').on(p.expiresAt),
    ],
  )
  .enableRLS()
