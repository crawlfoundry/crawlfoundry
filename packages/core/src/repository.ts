import { createHmac, randomUUID, timingSafeEqual, type KeyObject } from 'node:crypto'
import { PackageId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  RepositoryAction,
  RepositoryChange,
  RepositoryConnection,
  RepositoryResult,
  type PublicationState,
} from '@crawlfoundry/contracts/repository'
import type { Database, Principal } from '@crawlfoundry/database'
import * as store from '@crawlfoundry/database/repository'
import { digest, Fault } from './access.ts'
import type { ApprovedChange, GithubForge, GithubGrant } from './github-forge.ts'
import { moduleCommand } from './modules.ts'

type Context = store.RepositoryContext & { actor: string; stamp: string }
type Publication = store.Publication
type Deployment = NonNullable<Awaited<ReturnType<GithubForge['readDeployment']>>>
type Reason = NonNullable<RepositoryResult['reason']>
type Inspection = Awaited<ReturnType<GithubForge['inspectResult']>>
type Check = Pick<Context, 'connection' | 'domain' | 'packageId' | 'proposalId' | 'instruction'> & {
  purpose: 'preview' | 'production'
  deployment: Deployment
}

// Explicit server wiring only. The OAuth flow consumes one grant, and the crawl
// gateway verifies the actual affected pages with its own network restrictions.
export type RepositoryIntegration = Readonly<{
  forge: Omit<GithubForge, 'readFiles'>
  approvalKey: KeyObject
  grantInstallation(connection: RepositoryConnection, actorId: string): Promise<GithubGrant>
  previewOrigin(connection: RepositoryConnection): string
  checkSite(check: Check): Promise<boolean>
}>

type Session = {
  read(): Promise<Context>
  move(ctx: Context, event: store.Transition): Promise<void>
  integration: RepositoryIntegration
}

// Secret material and remote error bodies never reach the transport.
async function remote<T>(call: () => Promise<T>) {
  try {
    return await call()
  } catch (error) {
    if (error instanceof Fault && error.code === 'forbidden') throw new Fault('forbidden')
    throw new Fault('unavailable')
  }
}

function ticket(
  key: KeyObject,
  c: Context,
  p: Pick<Publication, 'operationKey' | 'base' | 'head' | 'diffDigest' | 'expiresAt'>,
  quarantined = false,
) {
  // c.digest covers the entire installation binding, task, run, brief and proposal.
  // This route cannot buy work. Its additional cost ceiling is always zero cents.
  const snapshot = [
    'publish-v1',
    c.actor,
    c.stamp,
    c.digest,
    p.base,
    p.head,
    p.diffDigest,
    0,
    p.expiresAt,
    p.operationKey,
    quarantined ? 'quarantine' : 'branch',
  ]
  return createHmac('sha256', key).update(JSON.stringify(snapshot)).digest('base64url')
}

function fromQuarantine(integration: RepositoryIntegration, c: Context, p: Publication) {
  return digest(ticket(integration.approvalKey, c, p, true)) === p.ticketHash
}

function current(integration: RepositoryIntegration, c: Context) {
  const p = c.publication
  if (
    !p?.current ||
    (digest(ticket(integration.approvalKey, c, p)) !== p.ticketHash &&
      !fromQuarantine(integration, c, p))
  )
    throw new Fault('conflict')
  return p
}

function view(
  c: Context,
  state: PublicationState,
  extra: Partial<Pick<RepositoryResult, 'reason' | 'review' | 'pullNumber'>> = {},
) {
  return RepositoryResult.parse({
    workspaceId: c.connection.workspaceId,
    packageId: c.packageId,
    proposalId: c.proposalId,
    summary: c.summary,
    access: c.connection.access,
    state,
    pullNumber: c.publication?.pullNumber ?? null,
    ...extra,
  })
}

async function invalidate(session: Session, c: Context, reason: Reason) {
  if (c.publication) await session.move(c, { state: 'stale' })
  return view(c, 'stale', { reason })
}

function mismatch(result: Inspection, p?: Publication): Reason | null {
  if (
    p &&
    (result.base !== p.base ||
      result.head !== p.head ||
      result.diffDigest !== p.diffDigest ||
      result.pullNumber !== p.pullNumber)
  )
    return 'revision'
  if (result.pullStatus === 'closed' || result.pullStatus === 'merged') return 'rejected'
  if ((result.pullStatus === 'absent') !== (result.pullNumber === null)) return 'revision'
  return result.checks === 'passed' ? null : 'checks'
}

function proposal({ packageId, proposalId, digest }: Context) {
  return { packageId, proposalId, digest }
}

function inspect(session: Session, c: Context) {
  return remote(() => session.integration.forge.inspectResult(c.connection, c.runId, proposal(c)))
}

async function checkedSite(
  i: RepositoryIntegration,
  c: Context,
  purpose: Check['purpose'],
  head: string,
  deployment: Deployment,
) {
  if (deployment.head !== head || !URL.canParse(deployment.url)) return false
  const url = new URL(deployment.url)
  const production = 'https://' + c.domain
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash)
    return false
  if (
    purpose === 'production'
      ? url.origin !== production
      : url.origin === production || url.origin !== i.previewOrigin(c.connection)
  )
    return false
  const { connection, domain, packageId, proposalId, instruction } = c
  return (
    (await remote(() =>
      i.checkSite({ purpose, connection, domain, packageId, proposalId, instruction, deployment }),
    )) === true
  )
}

// A draft may precede the first preview. A failed preview always blocks
// publication, and a merge always needs positive evidence for the same head.
async function checkedPreview(
  i: RepositoryIntegration,
  c: Context,
  { head, quarantined }: Pick<Inspection, 'head' | 'quarantined'>,
) {
  if (c.connection.access !== 'merge' || quarantined) return null
  const deployment = await remote(() => i.forge.readPreview(c.connection, head))
  if (!deployment) return null
  return (await checkedSite(i, c, 'preview', head, deployment)) ? deployment.deploymentId : false
}

async function review(session: Session, c: Context, proposalId: string) {
  const p = c.publication
  if (c.proposalId !== proposalId || (p && p.state !== 'review' && p.state !== 'draft'))
    throw new Fault('conflict')
  const result = await inspect(session, c)
  if (result.quarantined && (c.connection.access !== 'merge' || result.pullNumber !== null))
    return invalidate(session, c, 'rejected')
  const reason = mismatch(result)
  if (reason) return invalidate(session, c, reason)
  const i = session.integration
  const { base, head, diffDigest, pullNumber } = result
  const preview = await checkedPreview(i, c, result)
  if (preview === false) return invalidate(session, c, 'preview')
  const frozen = {
    base,
    head,
    diffDigest,
    pullNumber,
    operationKey: randomUUID(),
    expiresAt: Date.now() + 86_400_000,
  }
  const token = ticket(i.approvalKey, c, frozen, result.quarantined)
  await session.move(c, { state: 'review', ...frozen, ticketHash: digest(token) })
  return view(c, 'review', {
    pullNumber,
    review: { token, expiresAt: frozen.expiresAt, checks: true, preview: !!preview },
  })
}

// The forge calls this immediately before EACH remote effect, including the
// draft-to-ready transition. A revoked session, moved preview or changed task
// after our initial read cannot inherit the earlier decision.
async function authorize(session: Session, c: Context, p: Publication) {
  try {
    if (
      p.state === 'merge_pending' &&
      (!p.previewId || (await checkedPreview(session.integration, c, p)) !== p.previewId)
    )
      return false
    const live = current(session.integration, await session.read())
    return live.state === p.state && live.operationKey === p.operationKey && live.expiresAt > Date.now()
  } catch {
    return false
  }
}

async function resolveEffect(session: Session, c: Context, p: Publication, send: boolean) {
  const draft = p.state === 'draft_pending'
  const { base, head, diffDigest, pullNumber, expiresAt, operationKey } = p
  const change: ApprovedChange = {
    base,
    head,
    diffDigest,
    pullNumber,
    expiresAt,
    operationKey,
    action: draft ? 'draft' : 'merge',
    runId: c.runId,
    proposal: proposal(c),
    ...(draft && fromQuarantine(session.integration, c, p) ? { quarantined: true } : {}),
  }
  const forge = session.integration.forge
  const unknown = () => view(c, p.state, { reason: 'unknown' })
  let result: Awaited<ReturnType<GithubForge['applyApproved']>>
  try {
    result = send
      ? await forge.applyApproved(c.connection, change, () => authorize(session, c, p))
      : await forge.reconcile(c.connection, change)
  } catch {
    return unknown()
  }
  // Only a refusal before dispatch can release the pending operation. A failed
  // read says nothing about whether an earlier write reached the repository.
  if (send && result.status === 'blocked') return invalidate(session, c, 'rejected')
  if (result.status !== 'applied' || !result.pullNumber) return unknown()
  if (draft) {
    await session.move(c, { state: 'draft', pullNumber: result.pullNumber })
    return view(c, 'draft', { pullNumber: result.pullNumber })
  }
  if (!result.mergeCommit || result.pullNumber !== p.pullNumber) return unknown()
  await session.move(c, { state: 'merged', mergeCommit: result.mergeCommit })
  return view(c, 'merged')
}

async function sendOnce(session: Session, c: Context, p: Publication, event: store.Intent) {
  await session.move(c, event)
  const pending = await session.read()
  const receipt = current(session.integration, pending)
  if (receipt.operationKey !== p.operationKey || receipt.state !== event.state)
    throw new Fault('conflict')
  if (receipt.state === 'draft') return view(pending, 'draft')
  return resolveEffect(session, pending, receipt, true)
}

async function approve(session: Session, c: Context, p: Publication, token: string) {
  if (p.state !== 'review' || !timingSafeEqual(Buffer.from(digest(token)), Buffer.from(p.ticketHash)))
    throw new Fault('conflict')
  if (p.expiresAt <= Date.now()) return invalidate(session, c, 'expired')
  const result = await inspect(session, c)
  if ((result.quarantined === true) !== fromQuarantine(session.integration, c, p))
    return invalidate(session, c, 'revision')
  const reason = mismatch(result, p)
  if (reason) return invalidate(session, c, reason)
  if ((await checkedPreview(session.integration, c, result)) === false)
    return invalidate(session, c, 'preview')
  return sendOnce(session, c, p, {
    state: p.pullNumber ? 'draft' : 'draft_pending',
    ticketHash: digest(token),
  })
}

async function merge(session: Session, c: Context, p: Publication) {
  if (c.connection.access !== 'merge') return view(c, 'draft')
  if (p.expiresAt <= Date.now()) return invalidate(session, c, 'expired')
  const result = await inspect(session, c)
  const reason = result.quarantined ? 'revision' : mismatch(result, p)
  if (reason) return invalidate(session, c, reason)
  const previewId = await checkedPreview(session.integration, c, result)
  if (!previewId) return invalidate(session, c, 'preview')
  return sendOnce(session, c, p, { state: 'merge_pending', previewId })
}

async function recheck(session: Session, c: Context, p: Publication) {
  const i = session.integration
  const commit = p.mergeCommit
  if (!commit) throw new Fault('conflict')
  const deployment = await remote(() => i.forge.readDeployment(c.connection, commit))
  if (!deployment || deployment.head !== commit) return view(c, 'merged', { reason: 'deployment' })
  if (!(await checkedSite(i, c, 'production', commit, deployment)))
    return view(c, 'merged', { reason: 'recheck' })
  await session.move(c, { state: 'verified', deploymentId: deployment.deploymentId })
  return view(c, 'verified')
}

async function act(session: Session, action: RepositoryAction) {
  const c = await session.read()
  if (action.action === 'review') return review(session, c, action.proposalId)
  if (action.action === 'approve')
    return approve(session, c, current(session.integration, c), action.token)
  const p = c.publication
  if (!p) throw new Fault('conflict')
  // Recover an uncertain receipt under a fresh manager session. Only the
  // original unchanged authorization may progress from draft to merge.
  if (!p.recoverable) current(session.integration, c)
  if (p.state === 'draft_pending' || p.state === 'merge_pending')
    return resolveEffect(session, c, p, false)
  // Repeating a receipt check must never advance a confirmed draft or start a crawl.
  if (action.action === 'recover') return view(c, p.state)
  switch (p.state) {
    case 'draft':
      return merge(session, c, p)
    case 'merged':
      return recheck(session, c, p)
    case 'review':
    case 'verified':
      return view(c, p.state)
  }
}

export function repositoryService(db: Database, integration: RepositoryIntegration) {
  if (integration.approvalKey.type !== 'secret' || (integration.approvalKey.symmetricKeySize ?? 0) < 32)
    throw new Fault('unavailable')
  async function prepare(
    actor: Principal,
    site: WorkspaceId,
    raw: Extract<RepositoryChange, { action: 'connect' }>,
  ) {
    const input = RepositoryChange.parse(raw)
    if (input.action !== 'connect') throw new Fault('invalid_request')
    return moduleCommand('agents', db, actor, site, async (tx, s) => {
      const settings = await store.settings(tx, s)
      if (settings.revision !== input.revision) throw new Fault('conflict')
      const connection = RepositoryConnection.strip().parse({
        ...input,
        workspaceId: s.site,
        organizationId: s.org,
        revision: input.revision + 1,
      })
      return { connection, actorId: s.actor, stamp: s.stamp, input }
    })
  }
  return {
    prepare,
    settings(actor: Principal, site: WorkspaceId) {
      return moduleCommand('agents', db, actor, site, store.settings)
    },
    async change(actor: Principal, site: WorkspaceId, raw: RepositoryChange) {
      const input = RepositoryChange.parse(raw)
      const target = input.action === 'connect' ? await prepare(actor, site, input) : null
      if (target) {
        const { connection, actorId } = target
        await remote(async () => {
          const grant = await integration.grantInstallation(connection, actorId)
          if (grant.actorId !== actorId) throw new Fault('forbidden')
          await integration.forge.verifyInstallation(connection, grant)
          await integration.forge.readVersion(connection)
        })
      }
      return moduleCommand('agents', db, actor, site, async (tx, s) => {
        if (target && s.stamp !== target.stamp) throw new Fault('forbidden')
        const result = await store.change(tx, s, input.revision, target?.connection ?? null)
        if (!result) throw new Fault('conflict')
        return result
      })
    },
    act(actor: Principal, site: WorkspaceId, task: PackageId, raw: RepositoryAction) {
      const id = PackageId.parse(task)
      return act(
        {
          integration,
          read: () =>
            moduleCommand('agents', db, actor, site, async (tx, s) => {
              const c = await store.read(tx, s, id)
              if (!c) throw new Fault('not_found')
              return { ...c, actor: s.actor, stamp: s.stamp }
            }),
          move: (c, event) =>
            moduleCommand('agents', db, actor, site, async (tx, s) => {
              if (s.stamp !== c.stamp || !(await store.move(tx, s, c, event)))
                throw new Fault('conflict')
            }),
        },
        RepositoryAction.parse(raw),
      )
    },
  }
}
