import type { ProjectHint } from '@crawlfoundry/contracts/repository'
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
  detectProject,
  listFiles,
  inspectedPatch,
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

export const MergeMethod = z.enum(['merge', 'squash', 'rebase'])
export const MergeBlock = z.enum(['merge_unreadable', 'merge_restricted'])
export const MergePolicy = z.union([MergeMethod, MergeBlock])
type Method = z.infer<typeof MergeMethod>
type Policy = z.infer<typeof MergePolicy>

const Change = z.object({
  runId: z.uuid(),
  operationKey: z.uuid(),
  expiresAt: id,
  action: z.enum(['draft', 'merge']),
  mergeMethod: MergeMethod.optional(),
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
  reason?: z.infer<typeof MergeBlock> | undefined
  status: 'applied' | 'blocked' | 'acceptance_unknown'
  pullNumber: number | null
  mergeCommit: string | null
}>
type Inspection = Readonly<{
  mergePolicy?: Policy | undefined
  before?: RepositoryFiles | undefined
  files?: RepositoryFiles | undefined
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
  detectProject?(connection: GithubConnection, signal?: AbortSignal): Promise<ProjectHint | null>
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
  merged_by: z.object({ id }).nullish(),
  mergeable: z.boolean().nullish(),
  mergeable_state: z.string().nullish(),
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

// Active rulesets and classic protection can both apply to the same branch.
const protectionQuery = `query Protection($owner:String!, $repo:String!, $ref:String!) {
  repository(owner:$owner, name:$repo) {
    databaseId
    ref(qualifiedName:$ref) {
      target { oid }
      branchProtectionRule { requiresLinearHistory lockBranch }
    }
  }
}`

async function protectedMethods(api: Api, c: GithubConnection, base: string, allowed: Set<Method>) {
  const rules = checked(
    z.array(
      z.object({
        type: z.string().min(1),
        parameters: z.object({ allowed_merge_methods: z.array(MergeMethod).optional() }).optional(),
      }),
    ),
    await api('/rules/branches/' + c.baseBranch),
  )
  const ref = z.object({
    target: z.object({ oid: z.literal(base) }),
    branchProtectionRule: z
      .object({ requiresLinearHistory: z.boolean(), lockBranch: z.boolean() })
      .nullable(),
  })
  const repository = z.object({ databaseId: z.literal(c.repositoryId), ref })
  const { data } = checked(
    z.object({ errors: z.never().optional(), data: z.object({ repository }) }),
    await api('/graphql', 'POST', {
      query: protectionQuery,
      variables: { owner: c.owner, repo: c.repo, ref: 'refs/heads/' + c.baseBranch },
    }),
  )
  const classic = data.repository.ref.branchProtectionRule
  requireEvidence(classic || rules.length)
  if (classic?.lockBranch) allowed.clear()
  if (classic?.requiresLinearHistory) allowed.delete('merge')
  for (const { type, parameters } of rules) {
    if (type === 'required_linear_history') allowed.delete('merge')
    if (type === 'merge_queue' || type === 'update') allowed.clear()
    if (type === 'pull_request') {
      requireEvidence(parameters?.allowed_merge_methods)
      for (const method of allowed)
        if (!parameters.allowed_merge_methods.includes(method)) allowed.delete(method)
    }
  }
}

async function mergePolicy(api: Api, c: GithubConnection, base: string): Promise<Policy> {
  try {
    const project = checked(
      z.object({
        id: z.literal(c.repositoryId),
        full_name: z.literal(c.owner + '/' + c.repo),
        allow_merge_commit: z.boolean(),
        allow_squash_merge: z.boolean(),
        allow_rebase_merge: z.boolean(),
      }),
      await api(''),
    )
    const branch = checked(
      z.object({
        name: z.literal(c.baseBranch),
        commit: z.object({ sha: z.literal(base) }),
        protected: z.boolean(),
      }),
      await api('/branches/' + c.baseBranch),
    )
    const allowed = new Set<Method>()
    if (project.allow_merge_commit) allowed.add('merge')
    if (project.allow_squash_merge) allowed.add('squash')
    if (project.allow_rebase_merge) allowed.add('rebase')
    if (branch.protected) await protectedMethods(api, c, base, allowed)
    return allowed.values().next().value ?? 'merge_restricted'
  } catch {
    return 'merge_unreadable'
  }
}

async function inspect(
  options: GithubOptions,
  c: GithubConnection,
  runId: string,
  proposal?: GithubProposal,
): Promise<Inspection> {
  const api = await session(options, c, 'review')
  const base = await tip(api, c.baseBranch)
  const policy = c.access === 'merge' ? { mergePolicy: await mergePolicy(api, c, base) } : {}
  if (options.quarantine && proposal && (await absent(api, runId))) {
    requireEvidence(!(await findPull(api, c, options.botId, runId)))
    const { head, diffDigest, checks, update, before } = await prepare(
      api,
      options.quarantine,
      { connection: c, runId, proposal },
      base,
    )
    return {
      ...policy,
      base,
      head,
      diffDigest,
      checks,
      before,
      files: update.tree,
      pullNumber: null,
      pullStatus: 'absent',
      mergeCommit: null,
      quarantined: true,
    }
  }
  const head = await tip(api, branch(runId))
  const { diffDigest, files, before } = await inspectedPatch(api, c, base, head)
  const pull = await findPull(api, c, options.botId, runId)
  if (pull) requireEvidence(pull.head.sha === head && pull.base.sha === base)
  const state = await checks(api, head)
  await currentRefs(api, c, runId, base, head)
  return {
    ...policy,
    base,
    head,
    diffDigest,
    files,
    before,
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

// Manual and automatic merges must both preserve the reviewed single commit.
async function mergedTree(api: Api, pull: Pull, method?: Method) {
  requireEvidence(pull.state === 'closed' && !pull.draft && pull.merged && pull.merge_commit_sha)
  const original = await gitCommit(api, pull.head.sha)
  const { parents, tree } = await gitCommit(api, pull.merge_commit_sha)
  requireEvidence(
    original.parents.length === 1 &&
      original.parents[0]?.sha === pull.base.sha &&
      tree.sha === original.tree.sha &&
      parents[0]?.sha === pull.base.sha &&
      (parents.length === 1
        ? method !== 'merge'
        : parents.length === 2 && parents[1]?.sha === pull.head.sha && (!method || method === 'merge')),
  )
  return pull.merge_commit_sha
}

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
        pull.base.sha === change.base &&
        pull.merged_by?.id === options.botId,
    )
    const mergeCommit = await mergedTree(api, pull, change.mergeMethod ?? 'merge')
    return { status: 'applied', pullNumber: pull.number, mergeCommit }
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
  let reason: Effect['reason']
  try {
    requireEvidence(
      now() < change.expiresAt &&
        c.access !== 'read' &&
        (action === 'draft' ? !pullNumber : c.access === 'merge' && pullNumber),
    )
    const read = await session(options, c, 'review')
    const checkPolicy = async (current?: Pull) => {
      if (c.access !== 'merge') return
      const policy = await mergePolicy(read, c, base)
      if (policy === 'merge_unreadable') reason = policy
      else if (
        policy !== change.mergeMethod ||
        (current && (current.mergeable !== true || current.mergeable_state !== 'clean'))
      )
        reason = 'merge_restricted'
      requireEvidence(!reason)
    }
    if (action === 'draft') await checkPolicy()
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
    requireEvidence((await inspectedPatch(read, c, base, head)).diffDigest === change.diffDigest)
    const beforeSend = async () => {
      await currentRefs(read, c, runId, base, head)
      await beforeWrite()
    }
    if (action === 'draft') {
      const pull = await livePull()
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
      const openPull = async () => {
        const pull = await livePull()
        requireEvidence(
          pull &&
            pull.head.sha === head &&
            pull.base.sha === base &&
            pull.state === 'open' &&
            !pull.merged &&
            (await checks(read, head)) === 'passed',
        )
        return pull
      }
      const pull = await openPull()
      if (pull.draft) {
        await checkPolicy()
        const ready = await session(options, c, 'draft')
        await beforeSend()
        await ready('/graphql', 'POST', { query: readyQuery, variables: { id: pull.node_id } })
      }
      const current = await openPull()
      requireEvidence(current.node_id === pull.node_id && !current.draft)
      await checkPolicy(current)
      const merge = await session(options, c, 'merge')
      await beforeSend()
      await decide(() =>
        merge('/pulls/' + current.number + '/merge', 'PUT', {
          sha: head,
          merge_method: change.mergeMethod,
        }),
      )
    }
  } catch {
    if (!sent || (settled && (await nothingDone(options, c, change))))
      return reason ? { ...blocked, reason } : blocked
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
    async detectProject(connection, signal) {
      const c = checked(Connection, connection)
      return detectProject(await session(options, c, 'source', signal), c)
    },
    async readVersion(connection) {
      const c = checked(Connection, connection)
      return tip(await session(options, c, 'source'), c.baseBranch)
    },
    async readPull(connection, runId, pullNumber) {
      const c = checked(Connection, connection)
      const api = await session(options, c, 'review')
      const pull = await findPull(api, c, options.botId, runId, pullNumber)
      if (!pull) return null
      return {
        status: pull.merged ? 'merged' : pull.state,
        number: pull.number,
        base: pull.base.sha,
        head: pull.head.sha,
        mergeCommit: pull.merged ? await mergedTree(api, pull) : null,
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
