import { z } from 'zod'
import { OrganizationId, PackageId, Revision, WorkspaceId } from './access.ts'
import { reasonEnum } from './reason-enum.ts'
import { ContentGate } from './content-gate.ts'
import { ProposalId } from './agents.ts'

const ticket = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const id = z.int().positive()
const binding = z.strictObject({
  installationId: id,
  repositoryId: id,
  owner: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/),
  repo: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$/),
  root: z
    .string()
    .max(240)
    .regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}(?:\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}){0,6})?$/),
  baseBranch: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  access: z.enum(['read', 'pull_request', 'merge']),
})
export const RepositoryConnection = binding.extend({
  organizationId: OrganizationId,
  workspaceId: WorkspaceId,
  revision: id,
})
export type RepositoryConnection = z.infer<typeof RepositoryConnection>

// Opens protected previews of the host. Only the GitHub service keeps it, no
// answer returns it.
export const PreviewSecret = z.string().regex(/^[a-zA-Z0-9_-]{16,128}$/)
export const RepositoryChange = z.discriminatedUnion('action', [
  binding.extend({ action: z.literal('connect'), revision: Revision }),
  // One of the projects confirmed for this organization. The server knows its names.
  z.strictObject({
    action: z.literal('choose'),
    installationId: id,
    repositoryId: id,
    // Only this folder may change. Left out, the same project keeps its folder.
    root: binding.shape.root.optional(),
    access: z.enum(['pull_request', 'merge']),
    revision: Revision,
  }),
  z.strictObject({ action: z.literal('disconnect'), revision: id }),
  // Null removes it. The connection and its approvals stay as they are.
  z.strictObject({ action: z.literal('protect'), revision: id, secret: PreviewSecret.nullable() }),
])
export type RepositoryChange = z.infer<typeof RepositoryChange>
export const ProjectHint = z.strictObject({
  kind: z.enum(['Next.js', 'Nuxt', 'Astro', 'SvelteKit', 'Gatsby', 'WordPress', 'Drupal', 'HTML']),
  file: z
    .string()
    .max(280)
    .regex(/^[a-zA-Z0-9_./-]+$/),
})
export type ProjectHint = z.infer<typeof ProjectHint>
export const RepositorySettings = z.strictObject({
  workspaceId: WorkspaceId,
  revision: Revision,
  connection: RepositoryConnection.nullable(),
  projectHint: ProjectHint.optional(),
})

// What the last look at a preview found. accepted: protected, and the stored
// secret opens it. Null until the host has built a preview.
export const RepositoryPreview = z.strictObject({
  state: z.enum(['open', 'protected', 'accepted', 'refused']).nullable(),
  saved: z.boolean(),
  checkedAt: z.int().positive().nullable(),
})
export type RepositoryPreview = z.infer<typeof RepositoryPreview>
export const RepositoryPreviews = z
  .array(RepositoryPreview.extend({ workspaceId: WorkspaceId, repositoryId: id }))
  .max(5000)
export type RepositoryPreviews = z.infer<typeof RepositoryPreviews>
// ready: people can connect. setup: the operator registers the app once.
// off: the GitHub service does not run.
export const RepositoryView = RepositorySettings.extend({
  // Only for a connection that goes live, where an unreadable preview stops it.
  preview: RepositoryPreview.optional(),
  service: z.enum(['ready', 'setup', 'off']),
  canSetUp: z.boolean(),
  // The service does not have this connection, for example after a restore. Kept
  // until somebody connects the website again.
  lost: z.literal(true).optional(),
})
export type RepositoryView = z.infer<typeof RepositoryView>
const projectDetails = {
  homepageHost: z.string().max(253).nullish(),
  updatedAt: id.nullish(),
}
export const GithubProject = binding
  .pick({
    repositoryId: true,
    owner: true,
    repo: true,
    baseBranch: true,
  })
  .extend(projectDetails)
export type GithubProject = z.infer<typeof GithubProject>
// One GitHub account as GitHub describes it to the person who signed in there.
export const GithubAccount = z.strictObject({
  installationId: id,
  account: binding.shape.owner,
  kind: z.enum(['person', 'organization']),
  // The account shares all of its projects.
  all: z.boolean(),
  projects: z.array(GithubProject).max(5000),
})
export type GithubAccount = z.infer<typeof GithubAccount>
export const RepositoryStart = z.strictObject({
  action: z.literal('start'),
  // Another account or more projects of a known one.
  add: z.boolean().optional(),
  // The page to return to. Without it: the website.
  from: z.literal('settings').optional(),
})

// Accounts of an organization ------------------------------------------------
export const GithubAccounts = z.strictObject({
  organizationId: OrganizationId,
  service: RepositoryView.shape.service,
  canSetUp: z.boolean(),
  // Owners and administrators remove accounts and send links to customers.
  canManage: z.boolean(),
  accounts: z.array(
    z.strictObject({
      installationId: id,
      account: z.string().nullable(),
      // all: shares every project.
      // ending: removed here, GitHub has not confirmed yet.
      // gone: ended on GitHub, the account came back as a new connection.
      // lost: the service has no access, for example after a restore. Never stored.
      state: z.enum(['ready', 'all', 'ending', 'gone', 'lost']),
      sites: z.array(
        z.strictObject({
          workspaceId: WorkspaceId,
          domain: z.string(),
          repositoryId: id,
          repo: z.string(),
          access: binding.shape.access,
          preview: RepositoryPreview.optional(),
          // Approvals that end when the website loses this project.
          open: z.int().nonnegative(),
        }),
      ),
    }),
  ),
  projects: z.array(
    z.strictObject({
      installationId: id,
      repositoryId: id,
      owner: z.string(),
      repo: z.string(),
      ...projectDetails,
    }),
  ),
  // Open links to customers, one per website at most.
  links: z.array(z.strictObject({ workspaceId: WorkspaceId, expiresAt: id })),
})
export type GithubAccounts = z.infer<typeof GithubAccounts>
// The person saw exactly these websites. Another one stops the removal.
export const GithubRemoval = z.strictObject({
  revision: Revision,
  sites: z.array(WorkspaceId).max(5000),
})
export const GithubRemoved = z.strictObject({ state: z.enum(['ended', 'ending']) })

// A customer shares a project without an account here -------------------------
export const GithubInvite = z.strictObject({ action: z.enum(['create', 'withdraw']) })
// The secret follows the # and exists only in this answer.
export const GithubInviteLink = z.strictObject({ url: z.url().nullable(), expiresAt: id.nullable() })
export const GithubGuestTicket = z.union([
  z.strictObject({ secret: ticket.optional() }),
  z.strictObject({ repositoryId: id }),
])
export const GithubGuest = z.strictObject({
  organization: z.string(),
  domain: z.string(),
  // open: nothing shared yet. all: the customer chooses one project. empty: none was.
  // taken: the account already works with another organization. failed: nothing changed.
  state: z.enum(['open', 'shared', 'all', 'empty', 'taken', 'failed']),
  account: z.string().nullable(),
  projects: z
    .array(GithubProject.omit({ baseBranch: true }))
    .max(5000)
    .optional(),
})
export type GithubGuest = z.infer<typeof GithubGuest>
export const RepositoryProbe = z.strictObject({
  reachable: z.boolean(),
  checkedAt: z.int().positive(),
})
// Without an account the app belongs to the person who confirms it on GitHub.
export const GithubRegistration = z.strictObject({
  account: binding.shape.owner.optional(),
  // The project belongs to a customer, who gets a link once the app exists.
  customer: z.boolean().optional(),
  // The page to return to.
  workspaceId: WorkspaceId.optional(),
  from: z.literal('settings').optional(),
})
export const GithubManifest = z.strictObject({ url: z.url(), manifest: z.string().max(4000) })

export const RepositoryAction = z.discriminatedUnion('action', [
  // Reads the stored state. The only action that never contacts GitHub.
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('review'), proposalId: ProposalId }),
  z.strictObject({
    action: z.literal('approve'),
    token: ticket,
    confirmed: z.literal(true),
    override: z.literal(true).optional(),
  }),
  z.strictObject({ action: z.literal('recover') }),
  z.strictObject({ action: z.literal('reconcile') }),
])
export type RepositoryAction = z.infer<typeof RepositoryAction>
export const PublicationState = z.enum([
  'review',
  'draft_pending',
  'draft',
  'merge_pending',
  'merged',
  'verified',
  'stale',
])
export type PublicationState = z.infer<typeof PublicationState>
export const publicationReasonFamily = {
  waiting: 'transient',
  revision: 'user',
  content: 'user',
  checks: 'site',
  preview: 'site',
  expired: 'user',
  deployment: 'site',
  recheck: 'transient',
  unknown: 'transient',
  rejected: 'user',
  merge_unreadable: 'site',
  merge_restricted: 'site',
  closed: 'user',
  cache: 'transient',
} as const
export const PublicationReason = reasonEnum(publicationReasonFamily)
export type PublicationReason = z.infer<typeof PublicationReason>
// What a person sees. Every page reads this one value, core/repository-stage.ts decides it.
export const PublicationStage = z.enum([
  // Waits for a person to approve it.
  'ready',
  // Approved. Crawl Foundry opens the pull request, waits for GitHub and merges.
  'in_progress',
  // The pull request is open and a person merges it on GitHub.
  'on_github',
  // Merged. Crawl Foundry looks for the change on the live website.
  'merged',
  // Merged some time ago and still not found on the live website.
  'not_live',
  // Found on the live website. The only stage that means done.
  'live',
  // The approval ended without a merge.
  'stopped',
])
export type PublicationStage = z.infer<typeof PublicationStage>
const progress = {
  packageId: PackageId,
  proposalId: ProposalId,
  stage: PublicationStage,
  reason: PublicationReason.optional(),
  pullNumber: id.nullable(),
  pullUrl: z.url().nullable(),
  mergedAt: id.nullable(),
  // When the change was found on the live website.
  checkedAt: id.nullable(),
}
export const RepositoryPublications = z.strictObject({
  workspaceId: WorkspaceId,
  publications: z
    .array(
      z.strictObject({
        ...progress,
        // What changes, cut to one line. Missing on databases before publication_summary.
        summary: z.string().max(200).optional(),
        // Whether this person may approve this change right now.
        canApprove: z.boolean(),
        // Somebody has to act. False while it moves on by itself.
        waitsForPerson: z.boolean(),
        // Cost of all agent runs of the task. Null: unknown or not for this person.
        spentCents: z.int().nonnegative().nullable(),
      }),
    )
    .max(500),
})
export type RepositoryPublications = z.infer<typeof RepositoryPublications>
// The user sees the outcome. Commit ids, digests and operation keys stay on the server.
export const RepositoryResult = z.strictObject({
  ...progress,
  workspaceId: WorkspaceId,
  // open: ready for a first review.
  state: z.enum([...PublicationState.options, 'open']),
  summary: z.string().max(4000),
  access: binding.shape.access,
  // Number of files an agent changed. Null for a branch prepared elsewhere.
  files: id.nullable(),
  review: z
    .strictObject({
      token: ticket,
      content: ContentGate,
      expiresAt: id,
      checks: z.boolean(),
      preview: z.boolean(),
      // Whether the host published the current version of the website by itself.
      // False: not recognizable, a merge may not change the website. Null: no merge here.
      publishes: z.boolean().nullable(),
      // Everything in the files beyond the before and after of the listed pages.
      // Empty: nothing else changes. Null: the server cannot tell.
      rest: z
        .array(z.strictObject({ path: z.string().max(240), before: z.string(), after: z.string() }))
        .max(16)
        .nullable(),
    })
    .optional(),
})
export type RepositoryResult = z.infer<typeof RepositoryResult>
