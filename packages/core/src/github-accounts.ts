import { randomBytes } from 'node:crypto'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { GithubAccount, GithubGuest } from '@crawlfoundry/contracts/repository'
import type { Database, Principal } from '@crawlfoundry/database'
import * as store from '@crawlfoundry/database/repository'
import { digest, Fault } from './access.ts'
import { logError } from './log.ts'
import { moduleCommand } from './modules.ts'
import { organizationAccess } from './organizations.ts'

// Tells the GitHub service which accounts an organization may use. It runs inside
// the transaction, so a refusal leaves nothing behind in the database either. Both
// sides keep what each person confirmed, so nobody replaces the list of another.
type Share = (
  organizationId: OrganizationId,
  person: string,
  installations: number[],
) => Promise<unknown>

export function readAccounts(db: Database, actor: Principal, id: OrganizationId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return db.read(actor, async (tx) => {
    await organizationAccess(tx, actor, id)
    const view = await store.githubAccounts(tx, id)
    if (!view) throw new Fault('forbidden')
    const projects = view.projects.map(
      ({ installationId, repositoryId, owner, repo, homepageHost, updatedAt }) => ({
        installationId,
        repositoryId,
        owner,
        repo,
        ...(homepageHost && { homepageHost }),
        ...(updatedAt && { updatedAt }),
      }),
    )
    return { ...view, organizationId: id, projects }
  })
}

// Stores what GitHub listed for the person who signed in there. The rest of the
// accounts already works with another organization.
export function confirmAccounts(
  db: Database,
  actor: Principal,
  place: { workspaceId: WorkspaceId; stamp: string },
  accounts: GithubAccount[],
  share: Share,
) {
  return moduleCommand('agents', db, actor, place.workspaceId, async (tx, s) => {
    // Rights may have ended while the person was at GitHub.
    if (s.stamp !== place.stamp) throw new Fault('forbidden')
    const states = new Map<number, Awaited<ReturnType<typeof store.confirmAccount>>>()
    // One order for everybody, so two sign-ins never wait for each other.
    for (const row of accounts.toSorted((x, y) => x.installationId - y.installationId))
      states.set(row.installationId, await store.confirmAccount(tx, s, row))
    const having = (...wanted: string[]) =>
      [...states].filter(([, state]) => wanted.includes(state)).map(([id]) => id)
    const stored = having('stored')
    if (stored.length) await share(s.org, s.actor, stored)
    return having('stored', 'ending')
  })
}

export async function createInvite(db: Database, actor: Principal, site: WorkspaceId) {
  const secret = randomBytes(32).toString('base64url')
  const expiresAt = await moduleCommand('agents', db, actor, site, (tx, s) =>
    store.inviteCustomer(tx, s, digest(secret)),
  )
  return { secret, expiresAt }
}
export function withdrawInvite(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleCommand('agents', db, actor, site, (tx, s) => store.inviteCustomer(tx, s, null))
}

// A customer has no account here. Only the secret of the link counts.
export async function openInvite(db: Database, secret: string) {
  const invite = await db.entry((tx) => store.openInvite(tx, digest(secret)))
  if (!invite) throw new Fault('not_found')
  return invite
}
export async function acceptInvite(
  db: Database,
  secretDigest: string,
  account: GithubAccount | undefined,
  share: Share,
): Promise<GithubGuest['state']> {
  if (!account?.projects.length) return 'empty'
  return db.entry(async (tx) => {
    const result = await store.acceptInvite(tx, secretDigest, account)
    if (result.state === 'expired') throw new Fault('not_found')
    // The organization is removing this account. The link stays valid until that is done.
    if (result.state === 'ending') throw new Fault('conflict')
    if (result.state === 'shared')
      await share(result.organizationId, result.person, [account.installationId])
    return result.state
  })
}

// The database ends every use at once. GitHub follows, and a silent GitHub keeps
// the account on the list as unfinished instead of pretending it is gone.
export async function removeAccount(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  removal: { installationId: number; revision: number; sites: WorkspaceId[] },
  release: () => Promise<unknown>,
) {
  if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
  const { expectedAccess } = actor
  const removed = await db.write(actor, (tx) => store.removeAccount(tx, id, expectedAccess, removal))
  if (!removed) throw new Fault('conflict')
  const ended = await release().then(
    () => true,
    () => false,
  )
  if (ended) await db.entry((tx) => store.endAccount(tx, removal.installationId))
  return ended ? ('ended' as const) : ('ending' as const)
}

// Accounts already removed here whose end GitHub has not confirmed. What
// fails again stays open for the next attempt.
export async function finishRemovals(
  db: Database,
  release: (organizationId: OrganizationId, installationId: number) => Promise<unknown>,
) {
  for (const { organization, installation } of await db.entry((tx) => store.endingAccounts(tx)))
    try {
      await release(organization, installation)
      await db.entry((tx) => store.endAccount(tx, installation))
    } catch (error) {
      logError('github.removal_failed', error)
    }
}
