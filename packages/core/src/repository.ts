import { createHmac, randomUUID, timingSafeEqual, type KeyObject } from 'node:crypto'
import { PackageId, type OrganizationId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  RepositoryAction,
  RepositoryChange,
  RepositoryConnection,
  RepositoryResult,
  RepositoryPublications,
  type PublicationReason,
  type RepositoryPreviews,
} from '@crawlfoundry/contracts/repository'
import { contentGate, requireDecision } from './content-gate.ts'
import type { RepositoryDraft, RepositoryFiles } from '@crawlfoundry/contracts/repository-source'
import type { Database, Principal } from '@crawlfoundry/database'
import { agents } from '@crawlfoundry/database'
import * as store from '@crawlfoundry/database/repository'
import { digest, Fault } from './access.ts'
import {
  MergeMethod,
  type ApprovedChange,
  type GithubForge,
  type GithubGrant,
  type PullStatus,
} from './github-forge.ts'
import { normalizedPatch } from './github-repository.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { unlisted } from './repository-change.ts'
import { changeTopic } from './repository-title.ts'
import { approvable, pullUrl, stageOf, waitsForPerson } from './repository-stage.ts'

type Context = store.RepositoryContext & { actor: string; stamp: string }
type Publication = store.Publication
type Deployment = NonNullable<Awaited<ReturnType<GithubForge['readDeployment']>>>
type Reason = PublicationReason
type Inspection = Awaited<ReturnType<GithubForge['inspectResult']>>
type Check = Pick<Context, 'connection' | 'domain' | 'packageId' | 'proposalId' | 'instruction'> & {
  purpose: 'preview' | 'production'
  // Null when the host reported none. Then only the public pages can prove a change.
  deployment: Deployment | null
}

// Explicit server wiring only. The OAuth flow consumes one grant, and the crawl
// gateway verifies the actual affected pages with its own network restrictions.
export type RepositoryIntegration = Readonly<{
  // draft: complete files of an agent. The broker turns them into a branch only
  // after the approval. Without them the branch has to exist already.
  forge: Omit<GithubForge, 'readFiles' | 'listFiles' | 'inspectResult' | 'applyApproved'> & {
    inspectResult(
      connection: RepositoryConnection,
      runId: string,
      proposal: ApprovedChange['proposal'],
      draft?: RepositoryDraft,
    ): ReturnType<GithubForge['inspectResult']>
    applyApproved(
      connection: RepositoryConnection,
      change: ApprovedChange,
      authorize: () => Promise<boolean>,
      draft?: RepositoryDraft,
    ): ReturnType<GithubForge['applyApproved']>
  }
  approvalKey: KeyObject
  // People choose from the projects confirmed for their organization. Without it
  // the grant below proves one single project.
  listed?: true
  grantInstallation(connection: RepositoryConnection, actorId: string): Promise<GithubGrant>
  // Null when the host assigns a new address to every preview.
  previewOrigin(connection: RepositoryConnection): string | null
  // Null when no page could be read. That is no evidence in either direction.
  // cached: the host already serves the new page, visitors still get the old one.
  checkSite(check: Check): Promise<boolean | 'cached' | null>
  // Reads the current files, so the approval can name every change.
  readFiles?: GithubForge['readFiles']
  // Forgets the connection outside the database, after it ended there.
  release?(workspaceId: WorkspaceId): Promise<void>
  // Keeps or removes the secret for protected previews, outside the database.
  protect?(connection: RepositoryConnection, secret: string | null): Promise<void>
  // What the service last saw of the previews. Contacts nobody.
  previews?(organizationId: OrganizationId): Promise<RepositoryPreviews>
}>

type Gate = Awaited<ReturnType<typeof contentGate>>
type Checked = { files: RepositoryFiles; before: RepositoryFiles; seal: string; changed?: true }
type Session = {
  read(checked?: Checked): Promise<Context>
  move(ctx: Context, event: store.Transition, inspection?: Inspection): Promise<Gate | undefined>
  // What the title of a new pull request may say about this change.
  topic(ctx: Context): Promise<ApprovedChange['topic']>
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
  mergeMethod?: ApprovedChange['mergeMethod'],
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
    ...(mergeMethod ? [mergeMethod] : []),
  ]
  return createHmac('sha256', key).update(JSON.stringify(snapshot)).digest('base64url')
}

// Recover the signed choices from the existing receipt. Old tickets can still be reconciled.
function plan(integration: RepositoryIntegration, c: Context, p: Publication) {
  for (const mergeMethod of [...MergeMethod.options, undefined]) {
    for (const quarantined of [false, true]) {
      if (digest(ticket(integration.approvalKey, c, p, quarantined, mergeMethod)) === p.ticketHash)
        return { quarantined, mergeMethod }
    }
  }
  return undefined
}

function current(integration: RepositoryIntegration, c: Context) {
  const p = c.publication
  if (!p?.current || !plan(integration, c, p)) throw new Fault('conflict')
  return p
}

function view(
  c: Context,
  state: RepositoryResult['state'],
  extra: Partial<Pick<RepositoryResult, 'reason' | 'review' | 'pullNumber'>> = {},
) {
  const { owner, repo, access } = c.connection
  const pullNumber = extra.pullNumber ?? c.publication?.pullNumber ?? null
  const mergedAt = state === 'merged' || state === 'verified' ? (c.mergedAt ?? Date.now()) : null
  return RepositoryResult.parse({
    workspaceId: c.connection.workspaceId,
    packageId: c.packageId,
    proposalId: c.proposalId,
    summary: c.summary,
    access,
    state,
    stage: stageOf({ state, access, expiresAt: c.publication?.expiresAt ?? null, mergedAt }),
    mergedAt,
    checkedAt: state === 'verified' ? (c.checkedAt ?? Date.now()) : null,
    files: c.change?.files.length ?? null,
    ...extra,
    pullNumber,
    pullUrl: pullUrl(owner + '/' + repo, pullNumber),
  })
}

async function invalidate(session: Session, c: Context, reason: Reason) {
  if (c.publication) await session.move(c, { state: 'stale', reason })
  return view(c, 'stale', { reason })
}

function mismatch(
  c: Context,
  result: Inspection,
  p?: Publication,
  method?: ApprovedChange['mergeMethod'],
): Reason | null {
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
  if (c.connection.access === 'merge') {
    if (!result.mergePolicy || result.mergePolicy === 'merge_unreadable') return 'merge_unreadable'
    if (result.mergePolicy === 'merge_restricted' || (p && result.mergePolicy !== method))
      return 'merge_restricted'
  }
  return result.checks === 'blocked' ? 'checks' : null
}

function proposal({ packageId, proposalId, digest }: Context) {
  return { packageId, proposalId, digest }
}

function draft(c: Context): RepositoryDraft | undefined {
  if (!c.change) return undefined
  const { repositoryId, base, createdAt, files } = c.change
  // Written for a repository that is no longer connected.
  if (repositoryId !== c.connection.repositoryId) throw new Fault('conflict')
  return { base, createdAt, files }
}

// The website moved on since the agent read it or since the review.
async function moved(session: Session, c: Context, base = c.change?.base) {
  if (!base) return false
  return (await remote(() => session.integration.forge.readVersion(c.connection))) !== base
}

async function inspect(session: Session, c: Context): Promise<Inspection> {
  const { forge, readFiles } = session.integration
  const result = await remote(() => forge.inspectResult(c.connection, c.runId, proposal(c), draft(c)))
  if (result.before && result.files) return result
  // A legacy broker returns only the digest. Accept local files only if both versions match.
  if (!readFiles || !c.change) throw new Fault('unavailable')
  const files = c.change.files.toSorted((a, b) => (a.path < b.path ? -1 : 1))
  const { base, head, diffDigest } = result
  const paths = files.map((file) => file.path)
  const before = [...(await remote(() => readFiles(c.connection, base, paths)))]
  if (normalizedPatch(base, head, [before, files]) !== diffDigest) throw new Fault('conflict')
  return { ...result, files, before }
}

async function checkedSite(
  i: RepositoryIntegration,
  c: Context,
  purpose: Check['purpose'],
  head: string,
  deployment: Deployment | null,
) {
  const { connection, domain, packageId, proposalId, instruction } = c
  const check = () =>
    remote(() =>
      i.checkSite({ purpose, connection, domain, packageId, proposalId, instruction, deployment }),
    )
  const fixed = i.previewOrigin(connection)
  if (!deployment) return purpose === 'production' && fixed === null && check()
  if (deployment.head !== head || !URL.canParse(deployment.url)) return false
  const url = new URL(deployment.url)
  const production = 'https://' + domain
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash)
    return false
  if (
    purpose === 'production'
      ? fixed !== null && url.origin !== production
      : url.origin === production || (fixed !== null && url.origin !== fixed)
  )
    return false
  return check()
}

// A draft may precede the first preview. A failed preview always blocks
// publication, and a merge always needs positive evidence for the same head.
async function checkedPreview(
  i: RepositoryIntegration,
  c: Context,
  { head, quarantined }: Pick<Inspection, 'head' | 'quarantined'>,
) {
  if (c.connection.access !== 'merge' || quarantined) return 'missing'
  const deployment = await remote(() => i.forge.readPreview(c.connection, head))
  if (!deployment) return 'missing'
  const seen = await checkedSite(i, c, 'preview', head, deployment)
  return seen === null ? 'unreadable' : seen === true && deployment.deploymentId
}

async function rest(session: Session, c: Context, base: string) {
  const { change, connection, instruction } = c
  const read = session.integration.readFiles
  if (!change || !read) return null
  const paths = change.files.map((file) => file.path)
  const old = await remote(() => read(connection, base, paths))
  return unlisted(old, change.files, instruction.pages)
}

// A host that did not publish the current version by itself will probably not
// publish the merge either. An unanswered question counts as not recognizable.
async function publishes(session: Session, c: Context, base: string) {
  if (c.connection.access !== 'merge') return null
  const { forge } = session.integration
  return forge.readDeployment(c.connection, base).then(
    (deployment) => deployment?.head === base,
    () => false,
  )
}

// A person can merge or close the pull request on GitHub at any time. Null when
// there is nothing to record. Recording never causes an effect.
async function follow(session: Session, c: Context) {
  const p = c.publication
  const { forge } = session.integration
  const expected = p ?? c.previous
  const pull = await remote(() => forge.readPull(c.connection, c.runId, expected?.pullNumber ?? null))
  if (!pull || pull.status === 'open') return null
  const { mergeCommit } = pull
  // An unverified merge receipt cannot become an external merge on the next read.
  if (mergeCommit && p?.state === 'merge_pending') return null
  if (!mergeCommit) {
    if (p) await session.move(c, { state: 'stale', reason: 'closed', external: true })
    return view(c, 'stale', { reason: 'closed', pullNumber: pull.number })
  }
  if (
    !expected ||
    expected.head !== pull.head ||
    expected.base !== pull.base ||
    (expected.pullNumber != null && expected.pullNumber !== pull.number)
  )
    return p ? invalidate(session, c, 'revision') : status(c)
  const known = p?.pullNumber ? c : await adopt(session, c, { ...pull, mergeCommit })
  await session.move(known, { state: 'merged', mergeCommit, external: true })
  return view(known, 'merged')
}

// No request sent before the end of an approval is still on its way after this.
const inFlight = 60_000
// Nothing is sent once the approval has ended. Without an open pull request an
// unanswered draft has nothing left to wait for. Null while there is one.
async function abandon(session: Session, c: Context) {
  const { forge } = session.integration
  const pull = await remote(() => forge.readPull(c.connection, c.runId, null))
  if (pull?.status === 'open') return null
  const ended = await invalidate(session, c, pull ? 'closed' : 'expired')
  return pull?.status === 'merged' ? follow(session, await session.read()) : ended
}

// The approval ended before the merge on GitHub. The receipt starts with the fact.
async function adopt(session: Session, c: Context, pull: PullStatus & { mergeCommit: string }) {
  await session.move(c, {
    state: 'review',
    operationKey: randomUUID(),
    base: pull.base,
    head: pull.head,
    diffDigest: digest(pull.mergeCommit),
    ticketHash: digest(randomUUID()),
    pullNumber: pull.number,
    expiresAt: Date.now() + 86_000_000,
  })
  return session.read()
}

async function review(session: Session, c: Context, proposalId: string) {
  const p = c.publication
  if (c.proposalId !== proposalId || (p && p.state !== 'review' && p.state !== 'draft'))
    throw new Fault('conflict')
  if (c.last || p?.pullNumber) {
    const outcome = await follow(session, c)
    if (outcome) return outcome
  }
  const result = await inspect(session, c).catch(async (error: unknown) => {
    if (error instanceof Fault && error.code === 'forbidden' && (await moved(session, c))) return null
    throw error
  })
  if (!result) return invalidate(session, c, 'revision')
  if (result.quarantined && (c.connection.access === 'read' || result.pullNumber !== null))
    return invalidate(session, c, 'rejected')
  const reason = mismatch(c, result)
  if (reason) return invalidate(session, c, reason)
  const i = session.integration
  const { base, head, diffDigest, pullNumber } = result
  const preview = await checkedPreview(i, c, result)
  if (preview === false) return invalidate(session, c, 'preview')
  const others = await rest(session, c, base)
  const automatic = await publishes(session, c, base)
  const frozen = {
    base,
    head,
    diffDigest,
    pullNumber,
    operationKey: randomUUID(),
    expiresAt: Date.now() + 86_400_000,
  }
  const method = c.connection.access === 'merge' ? MergeMethod.parse(result.mergePolicy) : undefined
  const token = ticket(i.approvalKey, c, frozen, result.quarantined, method)
  const gate = await session.move(c, { state: 'review', ...frozen, ticketHash: digest(token) }, result)
  if (!gate) throw new Fault('conflict')
  return view(c, 'review', {
    pullNumber,
    review: {
      content: gate.content,
      token,
      expiresAt: frozen.expiresAt,
      checks: result.checks === 'passed',
      preview: typeof preview === 'number',
      publishes: automatic,
      rest: others,
    },
  })
}

// The forge calls this immediately before EACH remote effect, including the
// draft-to-ready transition. A revoked session, moved preview or changed task
// after our initial read cannot inherit the earlier decision.
async function authorize(session: Session, c: Context, p: Publication, checked: Checked) {
  try {
    if (
      p.state === 'merge_pending' &&
      (!p.previewId || (await checkedPreview(session.integration, c, p)) !== p.previewId)
    )
      return false
    const live = current(session.integration, await session.read(checked))
    return (
      !live.outdated &&
      live.state === p.state &&
      live.operationKey === p.operationKey &&
      live.expiresAt > Date.now()
    )
  } catch {
    return false
  }
}

async function resolveEffect(session: Session, c: Context, p: Publication, send?: Checked) {
  const opening = p.state === 'draft_pending'
  const { base, head, diffDigest, pullNumber, expiresAt, operationKey } = p
  // Only a title. Without it the change still goes out under the neutral one.
  const topic = opening && send ? await session.topic(c).catch(() => undefined) : undefined
  const approved = plan(session.integration, c, p)
  const change: ApprovedChange = {
    ...(topic && { topic }),
    base,
    head,
    diffDigest,
    pullNumber,
    expiresAt,
    operationKey,
    action: opening ? 'draft' : 'merge',
    runId: c.runId,
    proposal: proposal(c),
    ...(approved?.mergeMethod && { mergeMethod: approved.mergeMethod }),
    ...(opening && approved?.quarantined ? { quarantined: true } : {}),
  }
  const forge = session.integration.forge
  const unknown = () => view(c, p.state, { reason: 'unknown' })
  let result: Awaited<ReturnType<GithubForge['applyApproved']>>
  try {
    result = send
      ? await forge.applyApproved(
          c.connection,
          change,
          () => authorize(session, c, p, send),
          opening ? draft(c) : undefined,
        )
      : await forge.reconcile(c.connection, change)
  } catch {
    return unknown()
  }
  // Only a refusal before dispatch can release the pending operation. A failed
  // read says nothing about whether an earlier write reached the repository.
  if (send && result.status === 'blocked')
    return invalidate(session, c, send.changed ? 'content' : (result.reason ?? 'rejected'))
  if (result.status !== 'applied' || !result.pullNumber) return unknown()
  if (opening) {
    await session.move(c, { state: 'draft', pullNumber: result.pullNumber })
    if (p.outdated) return view(c, 'stale', { reason: 'revision', pullNumber: result.pullNumber })
    return view(c, 'draft', { pullNumber: result.pullNumber })
  }
  if (!result.mergeCommit || result.pullNumber !== p.pullNumber) return unknown()
  await session.move(c, { state: 'merged', mergeCommit: result.mergeCommit })
  return view(c, 'merged')
}

function inspectedFiles(c: Context, result: Inspection) {
  return result.files ?? c.change?.files ?? []
}

async function sendOnce(
  session: Session,
  c: Context,
  p: Publication,
  result: Inspection,
  event: store.Intent,
) {
  const gate = await session.move(c, event, result)
  if (!gate && event.state === 'merge_pending') return invalidate(session, c, 'content')
  if (!gate) throw new Fault('conflict')
  const pending = await session.read()
  const receipt = current(session.integration, pending)
  if (receipt.operationKey !== p.operationKey || receipt.state !== event.state)
    throw new Fault('conflict')
  if (receipt.outdated) return invalidate(session, pending, 'revision')
  if (receipt.state === 'draft') return view(pending, 'draft')
  return resolveEffect(session, pending, receipt, {
    files: inspectedFiles(c, result),
    before: result.before ?? [],
    seal: gate.seal,
  })
}

async function approve(
  session: Session,
  c: Context,
  p: Publication,
  { token, override }: Extract<RepositoryAction, { action: 'approve' }>,
) {
  if (p.state !== 'review' || !timingSafeEqual(Buffer.from(digest(token)), Buffer.from(p.ticketHash)))
    throw new Fault('conflict')
  if (p.expiresAt <= Date.now()) return invalidate(session, c, 'expired')
  if (await moved(session, c, p.base)) return invalidate(session, c, 'revision')
  const result = await inspect(session, c)
  const approved = plan(session.integration, c, p)
  if (!approved || (result.quarantined === true) !== approved.quarantined)
    return invalidate(session, c, 'revision')
  const reason = mismatch(c, result, p, approved.mergeMethod)
  if (reason) return invalidate(session, c, reason)
  if ((await checkedPreview(session.integration, c, result)) === false)
    return invalidate(session, c, 'preview')
  return sendOnce(session, c, p, result, {
    ...(override && { override }),
    state: p.pullNumber ? 'draft' : 'draft_pending',
    ticketHash: digest(token),
  })
}

async function merge(session: Session, c: Context, p: Publication) {
  if (c.connection.access !== 'merge') return view(c, 'draft')
  if (p.expiresAt <= Date.now()) return invalidate(session, c, 'expired')
  if (await moved(session, c, p.base)) return invalidate(session, c, 'revision')
  const result = await inspect(session, c)
  const reason = result.quarantined
    ? 'revision'
    : mismatch(c, result, p, plan(session.integration, c, p)?.mergeMethod)
  if (reason) return invalidate(session, c, reason)
  const previewId = await checkedPreview(session.integration, c, result)
  if (previewId === false) return invalidate(session, c, 'preview')
  // The approval stays valid while GitHub is still working on it.
  if (previewId === 'unreadable') return view(c, 'draft', { reason: 'preview' })
  if (previewId === 'missing' || result.checks === 'pending')
    return view(c, 'draft', { reason: 'waiting' })
  return sendOnce(session, c, p, result, { state: 'merge_pending', previewId })
}

async function recheck(session: Session, c: Context, p: Publication) {
  const i = session.integration
  const commit = p.mergeCommit
  if (!commit) throw new Fault('conflict')
  const reported = await remote(() => i.forge.readDeployment(c.connection, commit))
  const deployment = reported?.head === commit ? reported : null
  const seen = await checkedSite(i, c, 'production', commit, deployment)
  if (seen === 'cached') return view(c, 'merged', { reason: 'cache' })
  if (seen !== true) return view(c, 'merged', { reason: deployment ? 'recheck' : 'deployment' })
  await session.move(c, { state: 'verified', deploymentId: deployment?.deploymentId ?? null })
  return view(c, 'verified')
}

// The approval ticket is only known to the browser that reviewed. After a
// reload an unanswered review is simply open again.
function status(c: Context) {
  const p = c.publication
  if (!p || p.state === 'review')
    return !p && c.last ? view(c, 'stale', { reason: c.last }) : view(c, 'open')
  if (p.state !== 'draft' || c.connection.access !== 'merge') return view(c, p.state)
  return p.expiresAt > Date.now()
    ? view(c, 'draft', { reason: 'waiting' })
    : view(c, 'stale', { reason: 'expired' })
}

async function act(session: Session, action: RepositoryAction) {
  const c = await session.read()
  if (action.action === 'status') return status(c)
  if (action.action === 'review') return review(session, c, action.proposalId)
  if (action.action === 'approve') return approve(session, c, current(session.integration, c), action)
  const p = c.publication
  const again = action.action === 'reconcile'
  if (!p) {
    if (again && c.last) return (await follow(session, c)) ?? status(c)
    throw new Fault('conflict')
  }
  if (again && p.state === 'draft') {
    const outcome = await follow(session, c)
    if (outcome) return outcome
    // The rest happens on GitHub. A merge from here still needs the approver.
    if (c.connection.access !== 'merge') return status(c)
  }
  if (p.state === 'draft_pending' && p.expiresAt + inFlight <= Date.now()) {
    const outcome = await abandon(session, c)
    if (outcome) return outcome
  }
  // Recover an uncertain receipt under a fresh manager session. Only the
  // original unchanged authorization may progress from draft to merge. After
  // the merge only the website is read, which needs no authorization.
  if (!p.recoverable && p.state !== 'merged') current(session.integration, c)
  if (p.state === 'draft_pending') return resolveEffect(session, c, p)
  if (p.state === 'merge_pending') {
    const result = await resolveEffect(session, c, p)
    return result.reason === 'unknown' ? ((await follow(session, c)) ?? result) : result
  }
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

// The most runs one read returns.
const runLimit = 200
// The stored progress of every change of a website, for the plan and its counts.
export function repositoryPublications(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('agents', db, actor, site, RepositoryPublications, async (tx, s) => {
    const rows = await store.publications(tx, s)
    const { costs, runs } = await agents.runs(tx, s, runLimit)
    // Older runs would be missing from the sum, so a full list proves nothing.
    const complete = costs && runs.length < runLimit
    const spent = (task: PackageId) => {
      const charged = runs.flatMap((run) =>
        run.packageId === task && run.chargedCents !== null ? [run.chargedCents] : [],
      )
      return complete && charged.length ? charged.reduce((sum, cents) => sum + cents, 0) : null
    }
    return {
      workspaceId: s.site,
      publications: rows.map(({ state, reason, manager, access, expiresAt, repository, ...row }) => {
        const stage = stageOf({ state, access, expiresAt, mergedAt: row.mergedAt })
        return {
          ...row,
          stage,
          ...(stage === 'stopped' ? { reason: reason ?? 'expired' } : reason && { reason }),
          pullUrl: pullUrl(repository, row.pullNumber),
          canApprove: manager && approvable(stage, reason),
          waitsForPerson: waitsForPerson(stage, reason),
          spentCents: spent(row.packageId),
        }
      }),
    }
  })
}

export function repositorySettings(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleCommand('agents', db, actor, site, store.settings)
}
// Whether this person may connect the website, and the rights that say so.
export function repositoryScope(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleCommand('agents', db, actor, site, async (tx, s) => {
    await store.settings(tx, s)
    return { workspaceId: s.site, stamp: s.stamp }
  })
}

const integrations = new WeakMap<Database, RepositoryIntegration>()
export function offerReconciliation(db: Database, integration?: RepositoryIntegration) {
  if (integration) integrations.set(db, integration)
}
export async function reconcile(db: Database, actor: Principal, site: WorkspaceId, task: PackageId) {
  const integration = integrations.get(db)
  if (!integration?.approvalKey || !integration.forge) throw new Fault('not_configured')
  return repositoryService(db, integration).act(actor, site, task, { action: 'reconcile' })
}

async function observe(session: Session) {
  const context = await session.read()
  const receipt = context.publication
  if (!receipt) return status(context)
  switch (receipt.state) {
    case 'draft_pending':
    case 'merge_pending':
      return resolveEffect(session, context, receipt)
    case 'draft':
      return receipt.pullNumber ? ((await follow(session, context)) ?? status(context)) : status(context)
    case 'merged':
      return recheck(session, context, receipt)
    case 'review':
    case 'verified':
      return status(context)
  }
}

export function repositoryService(db: Database, integration: RepositoryIntegration) {
  if (integration.approvalKey.type !== 'secret' || (integration.approvalKey.symmetricKeySize ?? 0) < 32)
    throw new Fault('unavailable')
  async function prepare(
    actor: Principal,
    site: WorkspaceId,
    raw: Extract<RepositoryChange, { action: 'connect' | 'choose' }>,
  ) {
    const input = RepositoryChange.parse(raw)
    if (input.action !== 'connect' && input.action !== 'choose') throw new Fault('invalid_request')
    if ((input.action === 'choose') !== (integration.listed === true)) throw new Fault('forbidden')
    return moduleCommand('agents', db, actor, site, async (tx, s) => {
      const settings = await store.settings(tx, s)
      if (settings.revision !== input.revision) throw new Fault('conflict')
      const { action, ...wanted } = input
      let project: object = {}
      if (action === 'choose') {
        const known = (await store.githubAccounts(tx, s.org, s.site))?.projects.find(
          (row) =>
            row.installationId === input.installationId && row.repositoryId === input.repositoryId,
        )
        if (!known) throw new Fault('not_found')
        const { connection: current } = settings
        const same = current?.repositoryId === input.repositoryId ? current.root : ''
        project = { ...known, root: input.root ?? same }
      }
      const connection = RepositoryConnection.strip().parse({
        ...wanted,
        ...project,
        workspaceId: s.site,
        organizationId: s.org,
        revision: input.revision + 1,
      })
      return { connection, actorId: s.actor, stamp: s.stamp, input }
    })
  }
  return {
    prepare,
    settings: (actor: Principal, site: WorkspaceId) => repositorySettings(db, actor, site),
    async change(actor: Principal, site: WorkspaceId, raw: RepositoryChange) {
      const input = RepositoryChange.parse(raw)
      if (input.action === 'protect') {
        const { protect } = integration
        if (!protect) throw new Fault('unavailable')
        // The same right as connecting. The service refuses any other connection.
        const settings = await moduleCommand('agents', db, actor, site, (tx, s) => store.settings(tx, s))
        const { connection } = settings
        if (!connection || settings.revision !== input.revision) throw new Fault('conflict')
        await remote(() => protect(connection, input.secret))
        return settings
      }
      const target = input.action === 'disconnect' ? null : await prepare(actor, site, input)
      if (target) {
        const { connection, actorId } = target
        await remote(async () => {
          const grant = await integration.grantInstallation(connection, actorId)
          if (grant.actorId !== actorId) throw new Fault('forbidden')
          await integration.forge.verifyInstallation(connection, grant)
          await integration.forge.readVersion(connection)
        }).catch((error: unknown) => {
          // The GitHub service no longer knows this project, for example after a restore.
          if (integration.listed && error instanceof Fault && error.code === 'forbidden')
            throw new Fault('not_found')
          throw error
        })
      }
      const hint =
        target && integration.forge.detectProject
          ? await integration.forge
              .detectProject(target.connection, AbortSignal.timeout(6000))
              .catch(() => null)
          : null
      const settings = await moduleCommand('agents', db, actor, site, async (tx, s) => {
        if (target && s.stamp !== target.stamp) throw new Fault('forbidden')
        // GitHub just confirmed this one project for the person.
        if (target && !integration.listed) {
          const { installationId, owner: account, repositoryId, repo, baseBranch } = target.connection
          const projects = [{ repositoryId, owner: account, repo, baseBranch }]
          const row = { installationId, account, kind: null, all: false, projects }
          if ((await store.confirmAccount(tx, s, row)) !== 'stored') throw new Fault('forbidden')
        }
        const result = await store.change(tx, s, input.revision, target?.connection ?? null, hint)
        if (!result) throw new Fault('conflict')
        return result
      })
      // The database already refuses every use. The copy outside is only tidied up.
      if (!target) await integration.release?.(site).catch(() => undefined)
      return settings
    },
    // Reads the current version with the stored connection and nothing else.
    async probe(actor: Principal, site: WorkspaceId) {
      const { connection } = await repositorySettings(db, actor, site)
      if (!connection) throw new Fault('not_found')
      const reachable = await integration.forge.readVersion(connection).then(
        () => true,
        () => false,
      )
      return { reachable, checkedAt: Date.now() }
    },
    async act(actor: Principal, site: WorkspaceId, task: PackageId, raw: RepositoryAction) {
      const program = actor.kind !== 'session'
      if (
        program &&
        (actor.kind === 'own_agent' ||
          actor.area !== 'actions' ||
          actor.right !== 'run' ||
          raw.action !== 'reconcile')
      )
        throw new Fault('forbidden')
      const id = PackageId.parse(task)
      const work: Session = {
        integration,
        read: (checked) =>
          moduleCommand('agents', db, actor, site, async (tx, s) => {
            const c = await store.read(tx, s, id)
            if (!c) throw new Fault('not_found')
            if (checked) {
              const gate = await contentGate(tx, s, c.instruction.pages, checked.files, checked.before)
              if (gate.seal !== checked.seal) {
                checked.changed = true
                throw new Fault('conflict')
              }
            }
            return { ...c, actor: s.actor, stamp: s.stamp }
          }),
        topic: (c) =>
          moduleCommand('agents', db, actor, site, async (tx, s) => {
            const { language, rule } = await store.topic(tx, s, id)
            return changeTopic(language, rule, c.instruction.pages)
          }),
        move: (c, event, inspection) =>
          moduleCommand('agents', db, actor, site, async (tx, s) => {
            if (s.stamp !== c.stamp) throw new Fault('conflict')
            const gate = inspection
              ? await contentGate(
                  tx,
                  s,
                  c.instruction.pages,
                  inspectedFiles(c, inspection),
                  inspection.before,
                )
              : undefined
            if (gate && 'ticketHash' in event && event.state !== 'review')
              requireDecision(gate.content, event.override)
            const proof = gate && { seal: gate.seal, checksum: gate.content.checksum }
            if (!(await store.move(tx, s, c, event, proof))) {
              if (event.state === 'merge_pending') return undefined
              throw new Fault('conflict')
            }
            return gate
          }),
      }
      return program ? observe(work) : act(work, RepositoryAction.parse(raw))
    },
  }
}
