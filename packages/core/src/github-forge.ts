import type { RepositoryFiles, RepositoryListing } from '@crawlfoundry/contracts/repository-source'
import { z } from 'zod'
import { digest } from './digest.ts'
import {
  Connection,
  checked,
  id,
  Refused,
  requireEvidence,
  session,
  sha,
  verifyInstallation,
  type Api,
  type GithubConnection,
  type GithubGrant,
  type GithubOptions as AppOptions,
} from './github-app.ts'
import {
  checks,
  deployment,
  gitCommit,
  latestVercelPreview,
  listFiles,
  patchDigest,
  readFiles,
  tip,
  type Checks,
  vercelPreview,
} from './github-repository.ts'
import {
  absent,
  branch,
  prepare,
  transfer,
  Proposal,
  type GithubProposal,
  type GithubQuarantine,
} from './github-quarantine.ts'
import { ChangeTopic, changeTitle } from './repository-title.ts'
export {
  sealGithubQuarantine,
  GithubQuarantineTarget,
  GithubQuarantineEvidence,
  type GithubProposal,
  type GithubQuarantine,
} from './github-quarantine.ts'
export type GithubOptions = AppOptions & Readonly<{ quarantine?: GithubQuarantine }>
export {
  createGithubState,
  endInstallation,
  listAccounts,
  refusal,
  Refused,
  type GithubConnection,
  type GithubGrant,
} from './github-app.ts'

const Change = z.object({
  runId: z.uuid(),
  operationKey: z.uuid(),
  expiresAt: id,
  action: z.enum(['draft', 'merge']),
  base: sha,
  head: sha,
  diffDigest: z.string().regex(/^[a-f0-9]{64}$/),
  pullNumber: id.nullish(),
  proposal: Proposal.optional(),
  quarantined: z.literal(true).optional(),
  // Kind, number and language only, so the title cannot carry any other text.
  topic: ChangeTopic.optional(),
})
export { Change as GithubChange, Proposal as GithubProposalSchema }
export type ApprovedChange = Readonly<z.infer<typeof Change>>
type Deployment = Readonly<{ url: string; head: string; deploymentId: number }> | null
type Effect = Readonly<{
  status: 'applied' | 'blocked' | 'acceptance_unknown'
  pullNumber: number | null
  mergeCommit: string | null
}>
type Inspection = Readonly<{
  quarantined?: true
  base: string
  head: string
  diffDigest: string
  checks: Checks
  pullNumber: number | null
  pullStatus: 'absent' | 'draft' | 'ready' | 'closed' | 'merged'
  mergeCommit: string | null
}>
export type PullStatus = Readonly<{
  status: 'open' | 'closed' | 'merged'
  number: number
  base: string
  head: string
  mergeCommit: string | null
}>
export type GithubForge = Readonly<{
  verifyInstallation(connection: GithubConnection, grant: GithubGrant): Promise<void>
  readVersion(connection: GithubConnection): Promise<string>
  listFiles(connection: GithubConnection, signal?: AbortSignal): Promise<RepositoryListing>
  readFiles(
    connection: GithubConnection,
    commit: string,
    paths: readonly string[],
    signal?: AbortSignal,
  ): Promise<readonly RepositoryFiles[number][]>
  inspectResult(
    connection: GithubConnection,
    runId: string,
    proposal?: GithubProposal,
  ): Promise<Inspection>
  // What happened to the pull request, also when a person acted on GitHub.
  readPull(
    connection: GithubConnection,
    runId: string,
    pullNumber: number | null,
  ): Promise<PullStatus | null>
  readPreview(connection: GithubConnection, head: string): Promise<Deployment>
  readDeployment(connection: GithubConnection, mergeCommit: string): Promise<Deployment>
  applyApproved(
    connection: GithubConnection,
    approved: ApprovedChange,
    authorize: () => Promise<boolean>,
  ): Promise<Effect>
  reconcile(connection: GithubConnection, approved: ApprovedChange): Promise<Effect>
}>

const Ref = z.object({ repo: z.object({ id }), ref: z.string(), sha })
const Pull = z.object({
  number: id,
  node_id: z.string().min(1),
  state: z.enum(['open', 'closed']),
  draft: z.boolean(),
  merged: z.boolean(),
  body: z.string(),
  user: z.object({ id }),
  head: Ref,
  base: Ref,
  merge_commit_sha: sha.nullable(),
})
type Pull = z.infer<typeof Pull>

function marker(change: ApprovedChange) {
  return '<!-- crawl-foundry ' + digest(change.operationKey) + ' -->'
}
async function findPull(
  api: Api,
  c: GithubConnection,
  botId: number,
  runId: string,
  number?: number | null,
) {
  if (!number) {
    const filter = new URLSearchParams({
      head: c.owner + ':' + branch(runId),
      base: c.baseBranch,
      state: 'all',
      per_page: '2',
    })
    const [found] = checked(
      z.array(z.object({ number: id })).max(1),
      await api('/pulls?' + filter.toString()),
    )
    if (!found) return null
    number = found.number
  }
  const pull = checked(Pull, await api('/pulls/' + number))
  requireEvidence(
    pull.number === number &&
      pull.user.id === botId &&
      pull.head.repo.id === c.repositoryId &&
      pull.base.repo.id === c.repositoryId &&
      pull.head.ref === branch(runId) &&
      pull.base.ref === c.baseBranch,
  )
  return pull
}

async function currentRefs(api: Api, c: GithubConnection, runId: string, base: string, head: string) {
  requireEvidence((await tip(api, branch(runId))) === head && (await tip(api, c.baseBranch)) === base)
}

async function inspect(
  options: GithubOptions,
  c: GithubConnection,
  runId: string,
  proposal?: GithubProposal,
): Promise<Inspection> {
  const api = await session(options, c, 'review')
  const base = await tip(api, c.baseBranch)
  if (options.quarantine && proposal && (await absent(api, runId))) {
    requireEvidence(!(await findPull(api, c, options.botId, runId)))
    const { head, diffDigest, checks } = await prepare(
      api,
      options.quarantine,
      { connection: c, runId, proposal },
      base,
    )
    return {
      base,
      head,
      diffDigest,
      checks,
      pullNumber: null,
      pullStatus: 'absent',
      mergeCommit: null,
      quarantined: true,
    }
  }
  const head = await tip(api, branch(runId))
  const diffDigest = await patchDigest(api, c, base, head)
  const pull = await findPull(api, c, options.botId, runId)
  if (pull) requireEvidence(pull.head.sha === head && pull.base.sha === base)
  const state = await checks(api, head)
  await currentRefs(api, c, runId, base, head)
  return {
    base,
    head,
    diffDigest,
    checks: state,
    pullNumber: pull?.number ?? null,
    pullStatus: !pull
      ? 'absent'
      : pull.merged
        ? 'merged'
        : pull.state === 'closed'
          ? 'closed'
          : pull.draft
            ? 'draft'
            : 'ready',
    mergeCommit: pull?.merged ? pull.merge_commit_sha : null,
  }
}

const unknownEffect = { status: 'acceptance_unknown', pullNumber: null, mergeCommit: null } as const
const blocked = { status: 'blocked', pullNumber: null, mergeCommit: null } as const

// A missing pull or a missing merge receipt is never evidence that a write
// did not happen. Recovery issues no write and never relies on an HTTP echo.
async function reconcile(
  options: GithubOptions,
  c: GithubConnection,
  change: ApprovedChange,
): Promise<Effect> {
  try {
    const api = await session(options, c, 'review')
    if (change.quarantined) {
      // The branch alone does not complete the draft intent.
      requireEvidence(change.action === 'draft')
      await currentRefs(api, c, change.runId, change.base, change.head)
    }
    const pull = await findPull(api, c, options.botId, change.runId, change.pullNumber)
    if (!pull || pull.head.sha !== change.head) return unknownEffect
    if (change.action === 'draft') {
      requireEvidence(
        pull.state === 'open' &&
          pull.draft &&
          !pull.merged &&
          pull.body === marker(change) &&
          pull.base.sha === change.base,
      )
      await currentRefs(api, c, change.runId, change.base, change.head)
      return { status: 'applied', pullNumber: pull.number, mergeCommit: null }
    }
    requireEvidence(
      change.pullNumber === pull.number &&
        pull.state === 'closed' &&
        !pull.draft &&
        pull.merged &&
        pull.merge_commit_sha,
    )
    const { parents } = await gitCommit(api, pull.merge_commit_sha)
    requireEvidence(
      parents.length === 2 && parents[0]?.sha === change.base && parents[1]?.sha === change.head,
    )
    return { status: 'applied', pullNumber: pull.number, mergeCommit: pull.merge_commit_sha }
  } catch {
    return unknownEffect
  }
}

const readyQuery =
  'mutation Ready($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { id isDraft } } }'

// Still no pull request, or still the same open one.
async function nothingDone(options: GithubOptions, c: GithubConnection, change: ApprovedChange) {
  try {
    const api = await session(options, c, 'review')
    const pull = await findPull(api, c, options.botId, change.runId, change.pullNumber)
    return change.action === 'draft' ? !pull : pull?.state === 'open' && !pull.merged
  } catch {
    return false
  }
}

async function apply(
  options: GithubOptions,
  c: GithubConnection,
  change: ApprovedChange,
  authorize: () => Promise<boolean>,
): Promise<Effect> {
  let sent = false
  // The write that decides has either not left yet or was clearly refused.
  let settled = !change.quarantined
  const decide = async (write: () => Promise<unknown>) => {
    settled = false
    await write().catch((error: unknown) => {
      settled = error instanceof Refused
      throw error
    })
  }
  const now = options.now ?? Date.now
  const { base, head, runId, action, pullNumber } = change
  try {
    requireEvidence(
      now() < change.expiresAt &&
        c.access !== 'read' &&
        (action === 'draft' ? !pullNumber : c.access === 'merge' && pullNumber),
    )
    const read = await session(options, c, 'review')
    const beforeWrite = async () => {
      requireEvidence((await authorize()) === true && now() < change.expiresAt)
      sent = true
    }
    const livePull = () => findPull(read, c, options.botId, runId, pullNumber)
    if (change.quarantined) {
      requireEvidence(action === 'draft' && options.quarantine && change.proposal)
      if (!(await absent(read, runId))) return reconcile(options, c, change)
      requireEvidence(!(await livePull()))
      const plan = await prepare(
        read,
        options.quarantine,
        { connection: c, runId, proposal: change.proposal },
        base,
      )
      requireEvidence(plan.head === head && plan.diffDigest === change.diffDigest)
      await transfer(options, read, c, runId, plan, beforeWrite)
      settled = true
    }
    await currentRefs(read, c, runId, base, head)
    requireEvidence((await patchDigest(read, c, base, head)) === change.diffDigest)
    const beforeSend = async () => {
      await currentRefs(read, c, runId, base, head)
      await beforeWrite()
    }
    const pull = await livePull()
    if (action === 'draft') {
      if (pull) {
        requireEvidence(pull.body === marker(change))
        return reconcile(options, c, change)
      }
      const draft = await session(options, c, 'draft')
      await beforeSend()
      await decide(() =>
        draft('/pulls', 'POST', {
          head: branch(runId),
          base: c.baseBranch,
          draft: true,
          maintainer_can_modify: false,
          title: changeTitle(change.topic),
          body: marker(change),
        }),
      )
    } else {
      requireEvidence(
        pull &&
          pull.head.sha === head &&
          pull.base.sha === base &&
          pull.state === 'open' &&
          !pull.merged &&
          (await checks(read, head)) === 'passed',
      )
      if (pull.draft) {
        const ready = await session(options, c, 'draft')
        await beforeSend()
        await ready('/graphql', 'POST', { query: readyQuery, variables: { id: pull.node_id } })
      }
      const merge = await session(options, c, 'merge')
      const current = await livePull()
      requireEvidence(
        current &&
          current.node_id === pull.node_id &&
          current.state === 'open' &&
          !current.draft &&
          !current.merged &&
          current.head.sha === head &&
          current.base.sha === base &&
          (await checks(read, head)) === 'passed',
      )
      await beforeSend()
      await decide(() =>
        merge('/pulls/' + current.number + '/merge', 'PUT', { sha: head, merge_method: 'merge' }),
      )
    }
  } catch {
    if (!sent || (settled && (await nothingDone(options, c, change)))) return blocked
  }
  return reconcile(options, c, change)
}

// Only for the broker, before it shows a bypass secret to a protected preview.
// Without a commit the newest preview.
export async function protectedPreview(
  options: GithubOptions,
  connection: GithubConnection,
  commit?: string,
) {
  const api = await session(options, checked(Connection, connection), 'deployment')
  return commit === undefined ? latestVercelPreview(api) : vercelPreview(api, checked(sha, commit))
}

export function createGithubForge(options: GithubOptions): GithubForge {
  checked(id, options.botId)
  const readDeployment = async (connection: GithubConnection, commit: string, production: boolean) => {
    const head = checked(sha, commit)
    return deployment(
      await session(options, checked(Connection, connection), 'deployment'),
      head,
      production,
    )
  }
  return {
    verifyInstallation: (connection, grant) => verifyInstallation(options, connection, grant),
    async readVersion(connection) {
      const c = checked(Connection, connection)
      return tip(await session(options, c, 'source'), c.baseBranch)
    },
    async readPull(connection, runId, pullNumber) {
      const c = checked(Connection, connection)
      const api = await session(options, c, 'review')
      const pull = await findPull(api, c, options.botId, runId, pullNumber)
      if (!pull) return null
      requireEvidence(!pull.merged || pull.merge_commit_sha)
      return {
        status: pull.merged ? 'merged' : pull.state,
        number: pull.number,
        base: pull.base.sha,
        head: pull.head.sha,
        mergeCommit: pull.merged ? pull.merge_commit_sha : null,
      }
    },
    async listFiles(connection, signal) {
      const c = checked(Connection, connection)
      return listFiles(await session(options, c, 'source', signal), c)
    },
    async readFiles(connection, commit, paths, signal) {
      const c = checked(Connection, connection)
      const frozen = checked(sha, commit)
      const requested = [...paths]
      const files = await readFiles(await session(options, c, 'source', signal), c, frozen, requested)
      signal?.throwIfAborted()
      return files
    },
    inspectResult: (connection, runId, proposal) =>
      inspect(
        options,
        checked(Connection, connection),
        checked(z.uuid(), runId),
        proposal && checked(Proposal, proposal),
      ),
    readPreview: (connection, head) => readDeployment(connection, head, false),
    readDeployment: (connection, head) => readDeployment(connection, head, true),
    applyApproved: (connection, change, authorize) =>
      apply(options, checked(Connection, connection), checked(Change, change), authorize),
    reconcile: (connection, change) =>
      reconcile(options, checked(Connection, connection), checked(Change, change)),
  }
}
