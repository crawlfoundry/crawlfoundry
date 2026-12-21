import { RepositoryFiles, RepositoryPaths } from '@crawlfoundry/contracts/repository-source'
import { z } from 'zod'
import { digest } from './digest.ts'
import { id, sha, checked, requireEvidence, type GithubConnection, type Api } from './github-app.ts'

export async function tip(api: Api, branch: string) {
  const ref = checked(
    z.object({
      ref: z.literal('refs/heads/' + branch),
      object: z.object({ type: z.literal('commit'), sha }),
    }),
    await api('/git/ref/heads/' + branch),
  )
  return ref.object.sha
}

export async function gitCommit(api: Api, commit: string) {
  return checked(
    z.object({ sha: z.literal(commit), tree: z.object({ sha }), parents: z.array(z.object({ sha })) }),
    await api('/git/commits/' + commit),
  )
}

const Entry = z.object({
  path: z.string(),
  type: z.enum(['tree', 'blob', 'commit']),
  mode: z.string(),
  sha,
  size: z.int().nonnegative().optional(),
})
export type Entry = z.infer<typeof Entry>
export async function tree(api: Api, hash: string) {
  const result = checked(
    z.object({ sha: z.literal(hash), truncated: z.literal(false), tree: z.array(Entry).max(25_000) }),
    await api('/git/trees/' + hash + '?recursive=1', undefined, undefined, 8_388_608),
  )
  const entries = new Map(result.tree.map((entry) => [entry.path, entry]))
  requireEvidence(entries.size === result.tree.length)
  return entries
}

function allowedPaths(c: GithubConnection, requested: readonly string[]) {
  const paths = checked(RepositoryPaths, requested)
  requireEvidence(paths.every((path) => !c.root || path.startsWith(c.root + '/')))
  return paths
}

export async function file(api: Api, entry: Entry | undefined) {
  requireEvidence(
    entry?.mode === '100644' &&
      entry.type === 'blob' &&
      entry.size !== undefined &&
      entry.size <= 16_384,
  )
  const blob = checked(
    z.object({
      sha: z.literal(entry.sha),
      size: z.literal(entry.size),
      encoding: z.literal('base64'),
      content: z.string(),
    }),
    await api('/git/blobs/' + entry.sha, undefined, undefined, 32_768),
  )
  const bytes = Buffer.from(blob.content, 'base64')
  requireEvidence(
    bytes.length === blob.size && bytes.toString('base64') === blob.content.replaceAll('\n', ''),
  )
  return { path: entry.path, mode: entry.mode, type: entry.type, content: bytes.toString('utf8') }
}

export async function readFiles(
  api: Api,
  c: GithubConnection,
  commit: string,
  requested: readonly string[],
) {
  const paths = allowedPaths(c, requested)
  requireEvidence((await tip(api, c.baseBranch)) === commit)
  const entries = await tree(api, (await gitCommit(api, commit)).tree.sha)
  const files = []
  for (const path of paths) files.push(await file(api, entries.get(path)))
  requireEvidence((await tip(api, c.baseBranch)) === commit)
  return checked(RepositoryFiles, files)
}

export function patchPaths(c: GithubConnection, changed: readonly string[]) {
  const sorted = allowedPaths(c, changed).sort()
  const buildFiles =
    /(?:^|\/)(?:ci|build|deploy|jenkinsfile|dockerfile|gulpfile|gruntfile|makefile|lock|lockfile)(?:[._/-]|$)/i
  requireEvidence(sorted.every((path) => !buildFiles.test(path)))
  return sorted
}

export function normalizedPatch(base: string, head: string, versions: RepositoryFiles[]) {
  return digest(JSON.stringify(['github-patch-v1', base, head, ...versions]))
}

// Only a single child commit can be proposed. An intermediate commit might
// publish secrets or automation files even if removed from the final tree.
export async function patchDigest(api: Api, c: GithubConnection, base: string, head: string) {
  requireEvidence(base !== head)
  const change = await gitCommit(api, head)
  requireEvidence(change.parents.length === 1 && change.parents[0]?.sha === base)
  const before = await tree(api, (await gitCommit(api, base)).tree.sha)
  const after = await tree(api, change.tree.sha)
  const paths = new Set([...before.keys(), ...after.keys()])
  const changed = [...paths].filter((path) => {
    const old = before.get(path),
      next = after.get(path)
    if ((old?.type === 'tree' || !old) && (next?.type === 'tree' || !next)) return false
    return old?.mode !== next?.mode || old?.sha !== next?.sha || old?.type !== next?.type
  })
  const sorted = patchPaths(c, changed)
  for (const path of paths) {
    const old = before.get(path),
      next = after.get(path)
    if (old?.type !== 'tree' && next?.type !== 'tree') continue
    requireEvidence((!old || old.mode === '040000') && (!next || next.mode === '040000'))
    if (old?.sha !== next?.sha) requireEvidence(sorted.some((file) => file.startsWith(path + '/')))
  }
  const versions = []
  for (const entries of [before, after]) {
    const files = []
    for (const path of sorted) {
      const entry = entries.get(path)
      if (entry) files.push(await file(api, entry))
    }
    versions.push(files.length ? checked(RepositoryFiles, files) : [])
  }
  return normalizedPatch(base, head, versions)
}

export async function passed(api: Api, head: string) {
  const runs = checked(
    z.object({
      total_count: z.int(),
      check_runs: z.array(
        z.object({
          head_sha: z.literal(head),
          status: z.string(),
          conclusion: z.string().nullable(),
        }),
      ),
    }),
    await api('/commits/' + head + '/check-runs?filter=latest&per_page=100'),
  )
  const statuses = checked(
    z.object({
      sha: z.literal(head),
      state: z.string(),
      total_count: z.int(),
      statuses: z.array(z.object({ state: z.string() })),
    }),
    await api('/commits/' + head + '/status?per_page=100'),
  )
  return (
    runs.total_count + statuses.total_count > 0 &&
    runs.total_count === runs.check_runs.length &&
    statuses.total_count === statuses.statuses.length &&
    runs.check_runs.every((run) => run.status === 'completed' && run.conclusion === 'success') &&
    (statuses.total_count === 0 || statuses.state === 'success') &&
    statuses.statuses.every((status) => status.state === 'success')
  )
}

export async function deployment(api: Api, head: string, production: boolean) {
  const environment = production ? 'Production' : 'Preview'
  const [latest] = checked(
    z.array(z.object({ id, sha, environment: z.string(), production_environment: z.boolean() })).max(1),
    await api('/deployments?sha=' + head + '&environment=' + environment + '&per_page=1'),
  )
  if (
    !latest ||
    latest.sha !== head ||
    latest.environment !== environment ||
    latest.production_environment !== production
  )
    return null
  const [status] = checked(
    z
      .array(
        z.object({ state: z.string(), environment: z.string(), environment_url: z.string().max(2048) }),
      )
      .max(1),
    await api('/deployments/' + latest.id + '/statuses?per_page=1'),
  )
  if (
    !status ||
    status.state !== 'success' ||
    status.environment !== environment ||
    !URL.canParse(status.environment_url)
  )
    return null
  const url = new URL(status.environment_url)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash)
    return null
  return { url: url.href, head, deploymentId: latest.id }
}
