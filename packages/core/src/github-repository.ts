import {
  fileLimit,
  RepositoryFiles,
  RepositoryPath,
  RepositoryPaths,
  type RepositoryListing,
} from '@crawlfoundry/contracts/repository-source'
import type { ProjectHint } from '@crawlfoundry/contracts/repository'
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
      entry.size <= fileLimit(entry.path),
  )
  const blob = checked(
    z.object({
      sha: z.literal(entry.sha),
      size: z.literal(entry.size),
      encoding: z.literal('base64'),
      content: z.string(),
    }),
    await api('/git/blobs/' + entry.sha, undefined, undefined, 2 * fileLimit(entry.path)),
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

// Only the broker sees the manifest. No build file enters the agent's file list.
const frameworks = [
  ['Next.js', 'next', /^next\.config\.(?:[cm]?js|ts)$/],
  ['Nuxt', 'nuxt', /^nuxt\.config\.(?:[cm]?js|ts)$/],
  ['Astro', 'astro', /^astro\.config\.(?:[cm]?js|ts)$/],
  ['SvelteKit', '@sveltejs/kit', /^svelte\.config\.[cm]?js$/],
  ['Gatsby', 'gatsby', /^gatsby-config\.(?:js|ts)$/],
  ['WordPress', '@wordpress/scripts', /^(?:wp-blog-header\.php|wp-includes\/version\.php)$/],
  ['Drupal', null, /^core\/lib\/Drupal\.php$/],
] as const

export async function detectProject(api: Api, c: GithubConnection): Promise<ProjectHint | null> {
  const base = await tip(api, c.baseBranch)
  const entries = await tree(api, (await gitCommit(api, base)).tree.sha)
  const prefix = c.root ? c.root + '/' : ''
  const hints = new Map<ProjectHint['kind'], string>()
  let html: string | undefined
  let manifest: Entry | undefined
  for (const entry of entries.values()) {
    if (!entry.path.startsWith(prefix) || entry.type !== 'blob' || entry.mode !== '100644') continue
    const name = entry.path.slice(prefix.length)
    if (name === 'package.json') manifest = entry
    if ((entry.size ?? Infinity) > 16_384 || !entry.size) continue
    if (/^index\.html?$/.test(name)) html = entry.path
    for (const [kind, , pattern] of frameworks) if (pattern.test(name)) hints.set(kind, entry.path)
  }
  if (manifest && (manifest.size ?? Infinity) <= 16_384) {
    const deps = z.record(z.string(), z.string()).optional()
    const { dependencies, devDependencies } = z
      .object({ dependencies: deps, devDependencies: deps })
      .parse(JSON.parse((await file(api, manifest)).content))
    for (const [kind, dependency] of frameworks)
      if (
        dependency &&
        !hints.has(kind) &&
        (Object.hasOwn(dependencies ?? {}, dependency) ||
          Object.hasOwn(devDependencies ?? {}, dependency))
      )
        hints.set(kind, manifest.path)
  }
  if (!manifest && !hints.size && html) hints.set('HTML', html)
  const [hint] = hints
  if (hints.size !== 1 || !hint || (await tip(api, c.baseBranch)) !== base) return null
  return { kind: hint[0], file: hint[1] }
}

// Automation and build files are never offered and never accepted.
const buildFiles =
  /(?:^|\/)(?:ci|build|deploy|jenkinsfile|dockerfile|gulpfile|gruntfile|makefile|lock|lockfile)(?:[._/-]|$)/i

export async function listFiles(api: Api, c: GithubConnection): Promise<RepositoryListing> {
  const base = await tip(api, c.baseBranch)
  const entries = await tree(api, (await gitCommit(api, base)).tree.sha)
  const all = [...entries.values()]
    .filter(
      (entry) =>
        entry.type === 'blob' &&
        entry.mode === '100644' &&
        (entry.size ?? Infinity) <= fileLimit(entry.path) &&
        (!c.root || entry.path.startsWith(c.root + '/')) &&
        !buildFiles.test(entry.path) &&
        RepositoryPath.safeParse(entry.path).success,
    )
    .map((entry) => entry.path)
    .sort()
  // The list has to fit into one frame of the local broker socket.
  let room = 200_000
  const paths = all.slice(0, 2000).filter((path) => (room -= path.length + 3) >= 0)
  return { base, paths, truncated: paths.length < all.length }
}

export function patchPaths(c: GithubConnection, changed: readonly string[]) {
  const sorted = allowedPaths(c, changed).sort()
  requireEvidence(sorted.every((path) => !buildFiles.test(path)))
  return sorted
}

export function normalizedPatch(base: string, head: string, versions: RepositoryFiles[]) {
  return digest(JSON.stringify(['github-patch-v1', base, head, ...versions]))
}

// Only a single child commit can be proposed. An intermediate commit might
// publish secrets or automation files even if removed from the final tree.
export async function inspectedPatch(api: Api, c: GithubConnection, base: string, head: string) {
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
  return { diffDigest: normalizedPatch(base, head, versions), before: versions[0]!, files: versions[1]! }
}

export type Checks = 'passed' | 'pending' | 'blocked'
// pending covers a repository that has not reported any check yet. Only a real
// success counts, skipped and neutral runs neither prove nor block anything.
export async function checks(api: Api, head: string): Promise<Checks> {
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
  if (runs.total_count !== runs.check_runs.length || statuses.total_count !== statuses.statuses.length)
    return 'blocked'
  const states = [
    ...runs.check_runs.map((run) => (run.status === 'completed' ? run.conclusion : 'pending')),
    ...statuses.statuses.map((status) => status.state),
  ].filter((state) => state !== 'skipped' && state !== 'neutral')
  if (states.some((state) => state !== 'success' && state !== 'pending')) return 'blocked'
  return states.length && states.every((state) => state === 'success') ? 'passed' : 'pending'
}

// GitHub's account of the Vercel app. GitHub names who reported a deployment,
// so nobody else who may write to the repository can speak for the host.
const vercel = 35_613_825
const Author = z.object({ id }).nullish()

export async function deployment(api: Api, head: string, production: boolean) {
  const found = await reported(api, head, production)
  return found && { url: found.url, head, deploymentId: found.deploymentId }
}

// The address of a preview that Vercel itself reported for this version.
export async function vercelPreview(api: Api, head: string) {
  const found = await reported(api, head, false)
  return found?.vercel ? new URL(found.url).origin : null
}

// The newest preview of any version, to try a secret before there is a change.
export async function latestVercelPreview(api: Api) {
  const list = await deployments(api, '?per_page=100')
  const previews = list.filter((item) => !live(item) && item.creator?.id === vercel)
  for (const item of previews.slice(0, 3)) {
    const found = await served(api, item)
    if (found?.vercel) return new URL(found.url).origin
  }
  return null
}

const Deployment = z.object({
  id,
  sha,
  environment: z.string(),
  production_environment: z.boolean(),
  creator: Author,
})
type Deployment = z.output<typeof Deployment>

async function deployments(api: Api, query: string) {
  return checked(z.array(Deployment).max(100), await api('/deployments' + query))
}

// Hosts name their environments differently ("Preview – shop"). GitHub's own
// flag decides which one serves the public website. Vercel reports its
// production without the flag and names it "Production".
const live = (item: Deployment) =>
  item.production_environment || /^production(?: |$)/i.test(item.environment)

async function reported(api: Api, head: string, production: boolean) {
  const list = await deployments(api, '?sha=' + head + '&per_page=20')
  const latest = list.find((item) => live(item) === production)
  return latest?.sha === head ? served(api, latest) : null
}

async function served(api: Api, latest: Deployment) {
  const [status] = checked(
    z
      .array(
        z.object({
          state: z.string(),
          environment: z.string(),
          environment_url: z.string().max(2048),
          creator: Author,
        }),
      )
      .max(1),
    await api('/deployments/' + latest.id + '/statuses?per_page=1'),
  )
  if (
    !status ||
    status.state !== 'success' ||
    status.environment !== latest.environment ||
    !URL.canParse(status.environment_url)
  )
    return null
  const url = new URL(status.environment_url)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash)
    return null
  return {
    url: url.href,
    deploymentId: latest.id,
    vercel: latest.creator?.id === vercel && status.creator?.id === vercel,
  }
}
