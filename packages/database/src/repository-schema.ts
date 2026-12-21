import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  foreignKey,
  integer,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { app, data, organization, workspace, millis } from './tenant-schema.ts'
import { changeProposals } from './agent-schema.ts'

const githubId = (name: string) => bigint(name, { mode: 'number' })

// An installation stays with one organization even when its last website disconnects.
export const repositoryInstallations = app
  .table(
    'repository_installation',
    {
      installationId: githubId('installation_id').primaryKey(),
      organizationId: organization(),
    },
    (t) => [
      unique('repository_installation_owner').on(t.installationId, t.organizationId),
      check('repository_installation_id', sql`${t.installationId} > 0`),
    ],
  )
  .enableRLS()

export const repositoryConnections = app
  .table(
    'repository_connection',
    {
      workspaceId: workspace().primaryKey(),
      organizationId: organization(),
      installationId: githubId('installation_id').notNull(),
      repositoryId: githubId('repository_id').notNull(),
      owner: text().notNull(),
      repo: text().notNull(),
      baseBranch: text('base_branch').notNull(),
      root: text().notNull(),
      access: text().notNull(),
      enabled: boolean().notNull(),
      revision: integer().notNull(),
    },
    (t) => [
      foreignKey({
        name: 'repository_installation_binding',
        columns: [t.installationId, t.organizationId],
        foreignColumns: [repositoryInstallations.installationId, repositoryInstallations.organizationId],
      }),
      check(
        'repository_connection_bound',
        sql`${t.repositoryId}>0 and ${t.revision}>0 and ${t.access} in ('read','pull_request','merge')
 and length(${t.owner}) between 1 and 39 and length(${t.repo}) between 1 and 100
 and length(${t.baseBranch}) between 1 and 255 and length(${t.root})<=512`,
      ),
    ],
  )
  .enableRLS()

// A receipt extends the existing proposal. No copy of instructions, credentials or URLs.
export const repositoryPublications = data
  .table(
    'repository_publication',
    {
      operationKey: uuid('operation_key').primaryKey(),
      workspaceId: workspace(),
      proposalId: uuid('proposal_id')
        .notNull()
        .references(() => changeProposals.id, { onDelete: 'cascade' }),
      proposalDigest: text('proposal_digest').notNull(),
      connectionRevision: integer('connection_revision').notNull(),
      reviewer: text().notNull(),
      accessStamp: text('access_stamp').notNull(),
      ticketHash: text('ticket_hash').notNull(),
      expiresAt: millis('expires_at').notNull(),
      baseSha: text('base_sha').notNull(),
      headSha: text('head_sha').notNull(),
      diffDigest: text('diff_digest').notNull(),
      state: text().notNull(),
      pullNumber: githubId('pull_number'),
      mergeCommit: text('merge_commit'),
      previewId: githubId('preview_id'),
      deploymentId: githubId('deployment_id'),
      checkedAt: millis('checked_at'),
    },
    (t) => [
      uniqueIndex('repository_live_publication')
        .on(t.proposalId)
        .where(sql`${t.state}<>'stale'`),
      check(
        'repository_publication_version',
        sql`${t.baseSha} ~ '^[0-9a-f]{40}$' and ${t.headSha} ~ '^[0-9a-f]{40}$' and ${t.headSha}<>${t.baseSha}
 and ${t.diffDigest} ~ '^[0-9a-f]{64}$' and ${t.ticketHash} ~ '^[0-9a-f]{64}$' and ${t.proposalDigest} ~ '^[0-9a-f]{64}$'
 and ${t.connectionRevision}>0 and ${t.expiresAt}>0 and (${t.pullNumber} is null or ${t.pullNumber}>0)`,
      ),
      check(
        'repository_publication_phase',
        sql`${t.state} in ('review','draft_pending','draft','merge_pending','merged','verified','stale')
 and (${t.state} not in ('draft','merge_pending','merged','verified') or ${t.pullNumber} is not null)
 and (${t.state} not in ('merge_pending','merged','verified') or ${t.previewId} is not null)
 and (${t.state} not in ('merged','verified') or (${t.mergeCommit} is not null and ${t.mergeCommit} ~ '^[0-9a-f]{40}$'))
 and (${t.state}<>'verified' or (${t.deploymentId} is not null and ${t.checkedAt} is not null))`,
      ),
    ],
  )
  .enableRLS()
