import { sql } from 'drizzle-orm'
import { uuid, text, integer, bigint, primaryKey, index, check } from 'drizzle-orm/pg-core'
import { data, workspaces, organizations, millis } from './tenant-schema.ts'

// The check and the cascading foreign key belong to the SQL migrations.
export const questionDemand = data
  .table(
    'question_demand',
    {
      workspaceId: uuid('workspace_id')
        .notNull()
        .references(() => workspaces.id, { onDelete: 'cascade' }),
      organizationId: uuid('organization_id')
        .notNull()
        .references(() => organizations.id, { onDelete: 'cascade' }),
      market: text().notNull(),
      language: text().notNull(),
      key: text().notNull(),
      engine: text().notNull(),
      checkId: uuid('check_id').notNull(),
      estimate: bigint({ mode: 'number' }),
      place: integer(),
      observedAt: millis('observed_at').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.market, t.language, t.key, t.engine] }),
      index('question_demand_check').on(t.checkId),
      check(
        'question_demand_bound',
        sql`${t.market} ~ '^[A-Z]{2}$' and ${t.language} ~ '^[a-z]{2}$' and length(${t.key}) between 2 and 512 and ${t.engine} in ('google','chatgpt') and ${t.estimate} between 0 and 10000000000 and ${t.place} between 1 and 2000 and ${t.observedAt}>0`,
      ),
    ],
  )
  .enableRLS()
