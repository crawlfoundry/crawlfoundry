import { createHash, createHmac, timingSafeEqual, type KeyObject } from 'node:crypto'
import { RepositoryFiles } from '@crawlfoundry/contracts/repository-source'
import { z } from 'zod'
import {
  Connection,
  checked,
  requireEvidence,
  session,
  sha,
  type Api,
  type GithubConnection,
  type GithubOptions,
} from './github-app.ts'
import {
  file,
  gitCommit,
  normalizedPatch,
  patchPaths,
  tip,
  tree,
  type Entry,
} from './github-repository.ts'

export const Proposal = z.strictObject({
  packageId: z.uuid(),
  proposalId: z.uuid(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
})
export type GithubProposal = Readonly<z.infer<typeof Proposal>>
const Target = z.strictObject({ connection: Connection, runId: z.uuid(), proposal: Proposal })
type Target = Readonly<z.input<typeof Target>>
const Evidence = z.strictObject({
  base: sha,
  createdAt: z.int().positive().max(253402300799999),
  // passed: a trusted collector ran the checks. pending: GitHub still has to.
  checks: z.enum(['passed', 'pending']),
  files: RepositoryFiles,
})
const Sealed = z.strictObject({ evidence: Evidence, signature: z.string().regex(/^[0-9a-f]{64}$/) })
export { Target as GithubQuarantineTarget, Evidence as GithubQuarantineEvidence }
export type GithubQuarantine = Readonly<{
  key: KeyObject
  read(target: Target): Promise<unknown>
}>

function mac(key: KeyObject, target: Target, evidence: z.output<typeof Evidence>) {
  requireEvidence(key.type === 'secret' && (key.symmetricKeySize ?? 0) >= 32)
  return createHmac('sha256', key)
    .update(JSON.stringify(['github-quarantine-v1', target, evidence]))
    .digest()
}

// Only the trusted collector, after local checks. The agent cannot attest to
// its own proposal. No endpoint accepts a file list, commit or Git destination.
export function sealGithubQuarantine(key: KeyObject, target: Target, input: z.input<typeof Evidence>) {
  const scope = checked(Target, target)
  const evidence = checked(Evidence, input)
  requireEvidence(scope.connection.access !== 'read')
  patchPaths(
    scope.connection,
    evidence.files.map((f) => f.path),
  )
  return { evidence, signature: mac(key, scope, evidence).toString('hex') }
}

// Git's wire object IDs are SHA-1. Approval and provenance use SHA-256 separately.
function gitId(kind: 'blob' | 'tree' | 'commit', body: Buffer) {
  return createHash('sha1')
    .update(kind + ' ' + body.length + '\0')
    .update(body)
    .digest('hex')
}

// Rebuild only the affected directories, deepest first. Git sorts a subtree
// like a name ending in '/', and encodes a tree mode without the leading zero.
function replacementTree(entries: ReadonlyMap<string, Entry>, files: RepositoryFiles) {
  const ids = new Map(files.map((f) => [f.path, gitId('blob', Buffer.from(f.content))]))
  const parents = new Set([''])
  for (const path of ids.keys()) {
    let i = path.lastIndexOf('/')
    while (i > 0) {
      const parent = path.slice(0, i)
      requireEvidence(entries.get(parent)?.type === 'tree' && entries.get(parent)?.mode === '040000')
      parents.add(parent)
      i = path.lastIndexOf('/', i - 1)
    }
  }
  const children = new Map<string, Entry[]>()
  for (const entry of entries.values()) {
    const i = entry.path.lastIndexOf('/')
    const parent = i < 0 ? '' : entry.path.slice(0, i)
    if (!parents.has(parent)) continue
    const list = children.get(parent) ?? []
    list.push(entry)
    children.set(parent, list)
  }
  for (const parent of [...parents].sort((a, b) => b.length - a.length)) {
    const list = children.get(parent)
    requireEvidence(list)
    const parts = list.map((entry) => {
      const name = entry.path.slice(entry.path.lastIndexOf('/') + 1)
      const order = Buffer.from(name + (entry.type === 'tree' ? '/' : '\0'))
      const header = Buffer.from(entry.mode.replace(/^0/, '') + ' ' + name + '\0')
      return {
        order,
        bytes: Buffer.concat([header, Buffer.from(ids.get(entry.path) ?? entry.sha, 'hex')]),
      }
    })
    parts.sort((a, b) => Buffer.compare(a.order, b.order))
    ids.set(parent, gitId('tree', Buffer.concat(parts.map((p) => p.bytes))))
  }
  return checked(sha, ids.get(''))
}

function commitFor(base: string, treeId: string, createdAt: number) {
  const timestamp = Math.floor(createdAt / 1000)
  const author = {
    name: 'Crawl Foundry',
    email: 'forge@crawl-foundry.invalid',
    date: new Date(timestamp * 1000).toISOString().replace('.000Z', 'Z'),
  }
  const identity = author.name + ' <' + author.email + '> ' + timestamp + ' +0000'
  const message = 'Crawl Foundry\n'
  const bytes = Buffer.from(
    [
      'tree ' + treeId,
      'parent ' + base,
      'author ' + identity,
      'committer ' + identity,
      '',
      message,
    ].join('\n'),
  )
  return {
    head: gitId('commit', bytes),
    commit: { tree: treeId, parents: [base], author, committer: author, message },
  }
}

export function branch(runId: string) {
  return 'cf/' + runId
}

export async function absent(api: Api, runId: string) {
  const refs = checked(
    z.array(z.object({ ref: z.literal('refs/heads/' + branch(runId)) })).max(1),
    await api('/git/matching-refs/heads/' + branch(runId)),
  )
  return refs.length === 0
}

export async function prepare(api: Api, source: GithubQuarantine, target: Target, base: string) {
  const scope = checked(Target, target)
  const c = scope.connection
  requireEvidence(c.access !== 'read')
  const { evidence, signature } = checked(Sealed, await source.read(structuredClone(scope)))
  requireEvidence(
    (evidence.base === base || evidence.checks === 'pending') &&
      timingSafeEqual(mac(source.key, scope, evidence), Buffer.from(signature, 'hex')),
  )
  const paths = patchPaths(
    c,
    evidence.files.map((f) => f.path),
  )
  const baseTree = (await gitCommit(api, base)).tree.sha
  const entries = await tree(api, baseTree)
  // Unrelated work may have landed since the agent read the files. Local checks
  // only hold for the exact version. GitHub's own checks still run on the result.
  if (evidence.base !== base) {
    const read = await tree(api, (await gitCommit(api, evidence.base)).tree.sha)
    requireEvidence(
      paths.every((path) => read.has(path) && read.get(path)?.sha === entries.get(path)?.sha),
    )
  }
  const originals = []
  const files = []
  for (const path of paths) {
    const original = await file(api, entries.get(path))
    const next = evidence.files.find((item) => item.path === path)
    requireEvidence(next && next.content !== original.content)
    originals.push(original)
    files.push(next)
  }
  const before = checked(RepositoryFiles, originals)
  const treeId = replacementTree(entries, files)
  const { head, commit } = commitFor(base, treeId, evidence.createdAt)
  const diffDigest = normalizedPatch(base, head, [before, files])
  requireEvidence(base !== head && treeId !== baseTree && (await tip(api, c.baseBranch)) === base)
  return {
    base,
    head,
    diffDigest,
    before,
    checks: evidence.checks,
    commit,
    update: { base_tree: baseTree, tree: files },
  }
}

// Create only. No PATCH, force update, deletion or caller-supplied ref. The
// caller has already persisted the exact approved draft intent.
export async function transfer(
  options: GithubOptions,
  api: Api,
  c: GithubConnection,
  runId: string,
  plan: Awaited<ReturnType<typeof prepare>>,
  beforeWrite: () => Promise<void>,
) {
  const write = await session(options, c, 'branch')
  async function send(path: string, body: unknown) {
    requireEvidence((await absent(api, runId)) && (await tip(api, c.baseBranch)) === plan.base)
    await beforeWrite()
    return write(path, 'POST', body)
  }
  checked(z.object({ sha: z.literal(plan.commit.tree) }), await send('/git/trees', plan.update))
  checked(z.object({ sha: z.literal(plan.head) }), await send('/git/commits', plan.commit))
  const ref = 'refs/heads/' + branch(runId)
  checked(
    z.object({
      ref: z.literal(ref),
      object: z.object({ sha: z.literal(plan.head), type: z.literal('commit') }),
    }),
    await send('/git/refs', { ref, sha: plan.head }),
  )
}
