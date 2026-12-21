import { sql } from 'drizzle-orm'
import { bigint, check, integer, text, uuid } from 'drizzle-orm/pg-core'
import { agentRuns, taskWakes } from './agent-schema.ts'
import { jobs, millis } from './tenant-schema.ts'

// One non-renewable approval per manual start. The wake owns actor, tenant,
// task and assignee. No repository content or GitHub credential is stored.
export const repositoryReads = jobs
  .table(
    'repository_read',
    {
      wakeId: uuid('wake_id')
        .primaryKey()
        .references(() => taskWakes.id, { onDelete: 'cascade' }),
      grantId: uuid('grant_id').unique().notNull().defaultRandom(),
      accessStamp: text('access_stamp').notNull(),
      briefVersion: integer('brief_version').notNull(),
      repositoryId: bigint('repository_id', { mode: 'number' }).notNull(),
      revision: integer().notNull(),
      commit: text('commit_sha').notNull(),
      paths: text().array().notNull(),
      grantedAt: millis('granted_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      revokedAt: millis('revoked_at'),
      generation: integer().notNull(),
      runId: uuid('run_id').references(() => agentRuns.id, { onDelete: 'cascade' }),
      claimedAt: millis('claimed_at'),
      fetchedAt: millis('fetched_at'),
      checkedAt: millis('checked_at'),
      checkResult: text('check_result'),
    },
    (t) => [
      check(
        'repository_read_bound',
        sql`${t.repositoryId}>0 and ${t.revision}>0 and ${t.generation}>0
        and ${t.briefVersion}>0 and ${t.commit} ~ '^[0-9a-f]{40}$' and ${t.commit}<>repeat('0',40)
        and cardinality(${t.paths}) between 1 and 16 and array_position(${t.paths},null) is null
        and ${t.expiresAt}=${t.grantedAt}+300000 and (${t.claimedAt} is null or ${t.runId} is not null)`,
      ),
      check(
        'repository_read_check',
        sql`(${t.fetchedAt} is null or ${t.claimedAt} is not null)
        and (${t.checkResult} is null)=(${t.checkedAt} is null)
        and (${t.checkedAt} is null or (${t.fetchedAt} is not null and ${t.checkResult} in ('pass','fail')))`,
      ),
    ],
  )
  .enableRLS()
