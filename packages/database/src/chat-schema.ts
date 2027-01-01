import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import type { ChatPayload } from '@crawlfoundry/contracts/chat'
import {
  app,
  billing,
  jobs,
  millis,
  organization,
  users,
  workspace,
  workspaces,
} from './tenant-schema.ts'

// The receipt outlives the transcript and its owner.
export const chatSales = billing
  .table(
    'chat_sale',
    {
      chatId: uuid('chat_id').primaryKey(),
      organizationId: uuid('organization_id').notNull(),
      workspaceId: uuid('workspace_id').notNull(),
      customerId: uuid('customer_id').notNull(),
      actor: text().notNull(),
      terms: jsonb().notNull(),
      maximumCents: integer('maximum_cents').notNull(),
      createdAt: millis('created_at').notNull(),
      holds: jsonb().notNull(),
      chargedCents: integer('charged_cents'),
      settledAt: millis('settled_at'),
    },
    (t) => [
      index('chat_sale_month').on(t.organizationId, t.createdAt),
      index('chat_sale_open')
        .on(t.createdAt)
        .where(sql`${t.settledAt} is null`),
      check(
        'chat_sale_terms',
        sql`jsonb_typeof(${t.terms})='object' and octet_length(${t.terms}::text)<=8192 and jsonb_typeof(${t.holds})='array'`,
      ),
      check(
        'chat_sale_amount',
        sql`${t.maximumCents} between 1 and 100 and (${t.settledAt} is null)=(${t.chargedCents} is null) and ${t.chargedCents} between 0 and ${t.maximumCents}`,
      ),
    ],
  )
  .enableRLS()

export const chats = app
  .table(
    'chat',
    {
      id: uuid().primaryKey().defaultRandom(),
      organizationId: organization(),
      customerId: uuid('customer_id'),
      workspaceId: workspace(),
      userId: text('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      title: text().notNull(),
      area: text().notNull(),
      tier: text().notNull(),
      limitCents: integer('limit_cents').notNull().default(100),
      retentionDays: integer('retention_days').notNull().default(90),
      lastAt: millis('last_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
    },
    (t) => [
      index('chat_history').on(t.userId, t.workspaceId, t.lastAt),
      index('chat_expiry').on(t.expiresAt),
      check(
        'chat_bounds',
        sql`length(title) between 1 and 200 and length(area) between 1 and 80
        and tier in ('fast','deep') and limit_cents between 1 and 100 and retention_days in (30,90,365)
        and last_at>0 and expires_at=last_at+retention_days*86400000::bigint`,
      ),
    ],
  )
  .enableRLS()

export const chatTurns = app
  .table(
    'chat_turn',
    {
      id: uuid().primaryKey().defaultRandom(),
      chatId: uuid('chat_id')
        .notNull()
        .references(() => chats.id, { onDelete: 'cascade' }),
      number: integer().notNull(),
      question: text().notNull(),
      view: jsonb('view_context'),
      state: text().notNull(),
      reason: text(),
      generation: integer().notNull().default(1),
      aiWay: text('ai_way'),
      planId: uuid('plan_id'),
      accessStamp: text('access_stamp').notNull(),
      proofHash: text('proof_hash'),
      createdAt: millis('created_at').notNull(),
      deadline: millis('deadline').notNull(),
      finishedAt: millis('finished_at'),
      model: text().notNull(),
      priceReceipt: uuid('price_receipt'),
      instructionVersion: integer('instruction_version').notNull(),
      feedback: text(),
      feedbackReason: text('feedback_reason'),
    },
    (t) => [
      unique('chat_turn_number').on(t.chatId, t.number),
      uniqueIndex('chat_active')
        .on(t.chatId)
        .where(sql`state in ('queued','running')`),
      index('chat_deadline')
        .on(t.deadline)
        .where(sql`state in ('queued','running')`),
      check(
        'chat_turn_reason',
        sql`reason in ('model_price','interrupted','unavailable','forbidden','limit_reached','not_shared','invalid_response')`,
      ),
      check(
        'chat_turn_bounds',
        sql`number>0 and generation>0 and created_at>0 and deadline=created_at+90000
        and length(question) between 1 and 16000 and length(model) between 1 and 200 and instruction_version>0
        and jsonb_typeof(view_context)='object' and octet_length(view_context::text)<=65536
        and state in ('queued','running','done','stopped','failed')
        and (state='failed')=(reason is not null) and (state in ('queued','running'))=(finished_at is null)
        and (state='running')=(proof_hash is not null) and proof_hash ~ '^[0-9a-f]{64}$'
        and feedback in ('up','down') and length(feedback_reason) between 1 and 200
        and (feedback_reason is null or feedback is not null)`,
      ),
    ],
  )
  .enableRLS()

export const chatParts = app
  .table(
    'chat_part',
    {
      turnId: uuid('turn_id')
        .notNull()
        .references(() => chatTurns.id, { onDelete: 'cascade' }),
      number: integer().notNull(),
      payload: jsonb().$type<ChatPayload>().notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.turnId, t.number] }),
      check(
        'chat_part_bounds',
        sql`number>0 and octet_length(payload::text)<=65536
        and jsonb_typeof(payload)='object' and payload ? 'kind' and payload->>'kind' is not null
        and payload->>'kind' in ('text','call','display','offer','task')
        and (payload->>'kind'<>'text' or coalesce(jsonb_typeof(payload->'text')='string' and length(payload->>'text')>0,false))`,
      ),
    ],
  )
  .enableRLS()

export const chatgptLinks = app
  .table('chatgpt_link', {
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    pending: jsonb(),
    planId: uuid('plan_id'),
    sealed: text(),
    expiresAt: millis('expires_at'),
    model: text(),
    reason: text(),
    day: integer().notNull().default(0),
    requests: integer().notNull().default(0),
  })
  .enableRLS()

export const planTexts = jobs
  .table(
    'plan_text',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id')
        .notNull()
        .references(() => workspaces.id, { onDelete: 'cascade' }),
      organizationId: organization(),
      actor: text().notNull(),
      sessionHash: text('session_hash').notNull(),
      accessStamp: text('access_stamp').notNull(),
      way: text().notNull(),
      planId: uuid('plan_id').notNull(),
      source: text().notNull(),
      reviewId: uuid('review_id'),
      createdAt: millis('created_at').notNull(),
      result: text(),
      reason: text(),
    },
    (t) => [index('plan_text_site').on(t.workspaceId, t.createdAt)],
  )
  .enableRLS()
