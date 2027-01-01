import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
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
      account: text(),
      kind: text(),
      state: text().notNull().default('ready'),
      connectedBy: text('connected_by'),
      connectedAt: millis('connected_at'),
    },
    (t) => [
      unique('repository_installation_owner').on(t.installationId, t.organizationId),
      check('repository_installation_id', sql`${t.installationId} > 0`),
      check(
        'repository_installation_state',
        sql`${t.state} in ('ready','all','ending','gone','ended')
 and (${t.kind} is null or ${t.kind} in ('person','organization')) and (${t.account} is null or length(${t.account}) between 1 and 39)`,
      ),
    ],
  )
  .enableRLS()

// A project of an account, confirmed by somebody or used by a website.
export const repositoryProjects = app
  .table(
    'repository_project',
    {
      installationId: githubId('installation_id').notNull(),
      repositoryId: githubId('repository_id').notNull(),
      organizationId: uuid('organization_id').notNull(),
      owner: text().notNull(),
      repo: text().notNull(),
      baseBranch: text('base_branch').notNull(),
      homepageHost: text('homepage_host'),
      updatedAt: millis('updated_at'),
    },
    (t) => [
      primaryKey({ columns: [t.installationId, t.repositoryId] }),
      foreignKey({
        name: 'repository_project_account',
        columns: [t.installationId, t.organizationId],
        foreignColumns: [repositoryInstallations.installationId, repositoryInstallations.organizationId],
      }).onDelete('cascade'),
      index('repository_project_organization').on(t.organizationId),
      check(
        'repository_project_bound',
        sql`${t.repositoryId}>0 and length(${t.owner}) between 1 and 39
 and length(${t.repo}) between 1 and 100 and length(${t.baseBranch}) between 1 and 255`,
      ),
    ],
  )
  .enableRLS()

// Who confirmed a project with full rights on GitHub. Each person answers only for
// themselves. For a customer with a link it is the website of the link.
export const repositoryConfirmations = app
  .table(
    'repository_confirmation',
    {
      installationId: githubId('installation_id').notNull(),
      repositoryId: githubId('repository_id').notNull(),
      person: text().notNull(),
      confirmedAt: millis('confirmed_at').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.installationId, t.repositoryId, t.person] }),
      foreignKey({
        name: 'repository_confirmation_project',
        columns: [t.installationId, t.repositoryId],
        foreignColumns: [repositoryProjects.installationId, repositoryProjects.repositoryId],
      }).onDelete('cascade'),
    ],
  )
  .enableRLS()

// One open link to a customer per website. Only the digest of the secret is stored.
export const repositoryInvites = app
  .table(
    'repository_invite',
    {
      workspaceId: workspace().primaryKey(),
      organizationId: organization(),
      digest: text().notNull(),
      epoch: uuid().notNull(),
      issuer: text().notNull(),
      issuerStamp: text('issuer_stamp').notNull(),
      expiresAt: millis('expires_at').notNull(),
    },
    (t) => [
      unique('repository_invite_digest').on(t.digest),
      check('repository_invite_sealed', sql`${t.digest} ~ '^[0-9a-f]{64}$'`),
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
      projectHint: jsonb('project_hint'),
      boundAt: millis('bound_at'),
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
      reason: text(),
      pullNumber: githubId('pull_number'),
      mergeCommit: text('merge_commit'),
      mergedAt: millis('merged_at'),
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
 and (${t.state}<>'merge_pending' or ${t.previewId} is not null)
 and (${t.state} not in ('merged','verified') or (${t.mergeCommit} is not null and ${t.mergeCommit} ~ '^[0-9a-f]{40}$'))
 and (${t.state}<>'verified' or ${t.checkedAt} is not null)`,
      ),
    ],
  )
  .enableRLS()

// Complete new file contents of a proposal. After the live check only the digest stays.
export const changeFiles = data
  .table(
    'change_files',
    {
      proposalId: uuid('proposal_id')
        .primaryKey()
        .references(() => changeProposals.id, { onDelete: 'cascade' }),
      workspaceId: workspace(),
      repositoryId: githubId('repository_id').notNull(),
      baseSha: text('base_sha').notNull(),
      files: jsonb(),
      digest: text().notNull(),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      index('change_files_workspace').on(t.workspaceId),
      check(
        'change_files_bound',
        sql`${t.repositoryId}>0 and ${t.baseSha} ~ '^[0-9a-f]{40}$' and ${t.digest} ~ '^[0-9a-f]{64}$'
 and ${t.createdAt}>0 and (${t.files} is null or (jsonb_typeof(${t.files})='array'
 and jsonb_array_length(${t.files}) between 1 and 16 and octet_length(${t.files}::text)<=262144))`,
      ),
    ],
  )
  .enableRLS()
