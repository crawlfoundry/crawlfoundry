import { index, integer, jsonb, text, uuid } from 'drizzle-orm/pg-core'
import { app, jobs, millis, organization, users, workspaces } from './tenant-schema.ts'

export const personDevices = app
  .table('person_device', {
    id: uuid().primaryKey().defaultRandom(),
    owner: text()
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    epoch: text().notNull(),
    codeHash: text('code_hash').unique(),
    codeUntil: millis('code_until'),
    codeGroup: text('code_group'),
    codeSession: text('code_session'),
    attempts: integer().notNull().default(0),
    keyHash: text('key_hash').unique(),
    keyUntil: millis('key_until'),
    platform: text(),
    seenAt: millis('seen_at'),
    problem: text(),
  })
  .enableRLS()

export const personOrders = jobs
  .table(
    'person_order',
    {
      id: uuid().primaryKey(),
      organizationId: organization(),
      workspaceId: uuid('workspace_id')
        .notNull()
        .references(() => workspaces.id, { onDelete: 'cascade' }),
      creator: text().notNull(),
      deviceId: uuid('device_id')
        .notNull()
        .references(() => personDevices.id, { onDelete: 'cascade' }),
      kind: text().notNull(),
      generation: integer().notNull(),
      state: text().notNull(),
      createdAt: millis('created_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      request: jsonb(),
      seq: integer().notNull().default(0),
      event: jsonb(),
      answer: jsonb(),
    },
    (t) => [
      index('person_device_queue').on(t.deviceId, t.state, t.createdAt),
      index('person_expiry').on(t.expiresAt),
    ],
  )
  .enableRLS()

export const personalAi = app
  .table('personal_ai', {
    owner: text()
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    preferred: text(),
    recent: text().array().notNull(),
    geminiId: uuid('gemini_id'),
    sealed: text(),
    model: text(),
    reason: text(),
    day: integer().notNull().default(0),
    requests: integer().notNull().default(0),
  })
  .enableRLS()
