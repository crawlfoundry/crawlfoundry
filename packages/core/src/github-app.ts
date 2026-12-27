import { createHmac, randomUUID, sign, timingSafeEqual, type KeyObject } from 'node:crypto'
import { z } from 'zod'
import {
  GithubProject,
  RepositoryConnection as Connection,
  type GithubAccount,
} from '@crawlfoundry/contracts/repository'
import { Fault } from './fault.ts'

export const id = z.int().positive()
export const sha = z
  .string()
  .regex(/^[a-f0-9]{40}$/)
  .refine((value) => !/^0+$/.test(value))
export { Connection }
export type GithubConnection = Readonly<z.input<typeof Connection>>
export type GithubGrant = Readonly<{ actorId: string; state: string; userToken: string }>
export type GithubOptions = Readonly<{
  appId: number
  botId: number
  stateKey: KeyObject
  privateKey: () => Promise<KeyObject>
  transport: (request: Request) => Promise<Response>
  now?: () => number
}>

export function requireEvidence(valid: unknown): asserts valid {
  if (!valid) throw new Fault('forbidden')
}
export function checked<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input)
  requireEvidence(result.success)
  return result.data
}

function stateMac(key: KeyObject, connection: GithubConnection, actorId: string, nonce: string) {
  requireEvidence(key.type === 'secret' && (key.symmetricKeySize ?? 0) >= 32 && actorId.length > 0)
  return createHmac('sha256', key)
    .update(JSON.stringify(['github-install-v1', checked(Connection, connection), actorId, nonce]))
    .digest()
}
export function createGithubState(
  key: KeyObject,
  connection: GithubConnection,
  actorId: string,
  now: number,
) {
  const nonce = String(checked(id, now)) + '.' + randomUUID()
  return nonce + '.' + stateMac(key, connection, actorId, nonce).toString('base64url')
}

async function appJwt(options: GithubOptions) {
  try {
    const key = await options.privateKey()
    requireEvidence(key.type === 'private' && key.asymmetricKeyType === 'rsa')
    const now = Math.floor((options.now ?? Date.now)() / 1000)
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const body =
      encode({ alg: 'RS256', typ: 'JWT' }) +
      '.' +
      encode({ iat: now - 60, exp: now + 480, iss: String(checked(id, options.appId)) })
    return body + '.' + sign('RSA-SHA256', Buffer.from(body), key).toString('base64url')
  } catch {
    throw new Fault('unavailable')
  }
}

// GitHub answered and did nothing. Anything else leaves the outcome open.
export class Refused extends Fault {
  readonly status: number
  constructor(status: number) {
    super('unavailable')
    this.status = status
  }
}
export function refusal(status: number) {
  return status >= 400 && status < 500 && status !== 408 ? new Refused(status) : new Fault('unavailable')
}
async function responseJson(response: Response, limit: number): Promise<unknown> {
  if (!response.ok || response.redirected || !response.body) {
    await response.body?.cancel()
    throw refusal(response.status)
  }
  const chunks: Uint8Array[] = []
  for await (const chunk of response.body) {
    requireEvidence(chunk instanceof Uint8Array)
    limit -= chunk.byteLength
    if (limit < 0) throw new Fault('unavailable')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export type Api = (
  path: string,
  method?: 'POST' | 'PUT' | 'DELETE',
  body?: unknown,
  limit?: number,
) => Promise<unknown>
function api(options: GithubOptions, token: string, signal?: AbortSignal, expiry = Infinity): Api {
  return async (path, method, body, limit = 1_048_576) => {
    try {
      signal?.throwIfAborted()
      requireEvidence((options.now ?? Date.now)() < expiry && path.startsWith('/'))
      const timeout = AbortSignal.timeout(10_000)
      const request = new Request('https://api.github.com' + path, {
        method: method ?? 'GET',
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10',
          'User-Agent': 'Crawl-Foundry',
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const reply = await options.transport(request)
      return reply.status === 204 ? null : await responseJson(reply, limit)
    } catch (error) {
      throw error instanceof Refused ? error : new Fault('unavailable')
    }
  }
}

const permissions = {
  source: { contents: 'read' },
  review: { contents: 'read', pull_requests: 'read', statuses: 'read', checks: 'read' },
  deployment: { deployments: 'read' },
  draft: { pull_requests: 'write' },
  branch: { contents: 'write' },
  merge: { contents: 'write' },
} as const
const allowed: Readonly<Record<string, string>> = {
  metadata: 'read',
  contents: 'write',
  pull_requests: 'write',
  checks: 'read',
  statuses: 'read',
  deployments: 'read',
}
const permissionMap = z.record(z.string(), z.enum(['read', 'write']))
const repository = z.object({ id, full_name: z.string() })
const installation = z.object({
  id,
  app_id: id,
  account: z.object({ login: z.string() }),
  repository_selection: z.enum(['selected', 'all']),
  suspended_at: z.null(),
  permissions: permissionMap,
})
const tokenResponse = z.object({
  token: z.string().min(1),
  expires_at: z.iso.datetime(),
  permissions: permissionMap,
  repositories: z.array(repository).length(1),
  repository_selection: z.literal('selected'),
})
function checkRepo(c: GithubConnection, repo: z.infer<typeof repository> | undefined) {
  requireEvidence(repo?.id === c.repositoryId && repo.full_name === c.owner + '/' + c.repo)
}

async function* pages<T>(read: (page: number) => Promise<T[]>) {
  for (let page = 1; page <= 50; page++) {
    const rows = await read(page)
    requireEvidence(rows.length <= 100)
    yield* rows
    if (rows.length < 100) return
  }
}

export async function verifyInstallation(
  options: GithubOptions,
  connection: GithubConnection,
  grant: GithubGrant,
) {
  const c = checked(Connection, connection)
  const { actorId, state, userToken } = grant
  const [ts, uuid, mac, ...rest] = state.split('.')
  const age = (options.now ?? Date.now)() - Number(ts)
  requireEvidence(age >= 0 && age < 600_000 && z.uuid().safeParse(uuid).success && mac && !rest.length)
  const expected = stateMac(options.stateKey, c, actorId, ts + '.' + uuid)
  const actual = Buffer.from(mac, 'base64url')
  requireEvidence(
    mac === actual.toString('base64url') &&
      actual.length === expected.length &&
      timingSafeEqual(expected, actual),
  )
  const user = api(options, userToken)
  const installs = z.object({ installations: z.array(z.object({ id, app_id: id })) })
  let installed = false
  for await (const row of pages(async (page) => {
    const reply = await user('/user/installations?per_page=100&page=' + page)
    return checked(installs, reply).installations
  })) {
    if (row.id === c.installationId && row.app_id === options.appId) {
      installed = true
      break
    }
  }
  requireEvidence(installed)
  const listing = z.object({
    total_count: z.int().nonnegative(),
    repositories: z
      .array(repository.extend({ permissions: z.object({ admin: z.boolean() }).optional() }))
      .max(100),
  })
  let found: z.infer<typeof listing>['repositories'][number] | undefined
  for await (const repo of pages(async (page) => {
    const path = '/user/installations/' + c.installationId + '/repositories?per_page=100&page=' + page
    const result = checked(listing, await user(path))
    const remaining = Math.max(0, result.total_count - (page - 1) * 100)
    requireEvidence(result.repositories.length === Math.min(100, remaining))
    return result.repositories
  })) {
    if (repo.id !== c.repositoryId) continue
    requireEvidence(!found)
    found = repo
  }
  checkRepo(c, found)
  requireEvidence(c.access === 'read' || found?.permissions?.admin === true)
  await session(options, c, 'source')
}

// Every account this person can manage with the projects it shares. GitHub
// answers for the person, so nobody can add an account of someone else.
export async function listAccounts(options: GithubOptions, userToken: string) {
  const user = api(options, userToken)
  const installations = z.object({
    installations: z.array(
      z.object({
        id,
        app_id: id,
        account: z.object({ login: z.string(), type: z.string() }),
        repository_selection: z.enum(['selected', 'all']),
        suspended_at: z.string().nullable(),
      }),
    ),
  })
  const repositories = z.object({
    repositories: z.array(
      repository.extend({
        name: z.string(),
        default_branch: z.string(),
        archived: z.boolean(),
        homepage: z.string().nullish(),
        updated_at: z.string().nullish(),
        permissions: z.object({ admin: z.boolean() }).optional(),
      }),
    ),
  })
  const accounts: GithubAccount[] = []
  for await (const row of pages(async (page) => {
    const reply = await user('/user/installations?per_page=100&page=' + page)
    return checked(installations, reply).installations
  })) {
    if (row.app_id !== options.appId || row.suspended_at !== null) continue
    const { login, type } = row.account
    const all = row.repository_selection === 'all'
    const projects: GithubAccount['projects'] = []
    // Whoever manages none of its projects cannot bring this account along.
    let manages = false
    for await (const repo of pages(async (page) => {
      const path = `/user/installations/${row.id}/repositories?per_page=100&page=${page}`
      return checked(repositories, await user(path)).repositories
    })) {
      if (repo.permissions?.admin !== true) continue
      manages = true
      const url = repo.homepage && URL.canParse(repo.homepage) ? new URL(repo.homepage) : null
      const homepageHost = url && ['https:', 'http:'].includes(url.protocol) ? url.hostname : ''
      const updatedAt = Date.parse(repo.updated_at ?? '')
      const project = GithubProject.safeParse({
        repositoryId: repo.id,
        owner: login,
        repo: repo.name,
        baseBranch: repo.default_branch,
        ...(homepageHost && homepageHost.length <= 253 && { homepageHost }),
        ...(updatedAt > 0 && { updatedAt }),
      })
      if (project.success && !repo.archived && repo.full_name === login + '/' + repo.name)
        projects.push(project.data)
    }
    if (!manages) continue
    accounts.push({
      installationId: row.id,
      account: login,
      kind: type === 'Organization' ? 'organization' : 'person',
      all,
      projects,
    })
  }
  return accounts
}

// Ends the access of this app to one account, also for the next start of GitHub.
export async function endInstallation(options: GithubOptions, installationId: number) {
  const app = api(options, await appJwt(options))
  try {
    await app('/app/installations/' + checked(id, installationId), 'DELETE')
  } catch (error) {
    // Somebody already ended it on GitHub.
    if (!(error instanceof Refused && error.status === 404)) throw error
  }
}

export async function session(
  options: GithubOptions,
  c: GithubConnection,
  action: keyof typeof permissions,
  signal?: AbortSignal,
): Promise<Api> {
  if (action === 'draft' || action === 'branch') requireEvidence(c.access !== 'read')
  if (action === 'merge') requireEvidence(c.access === 'merge')
  const app = api(options, await appJwt(options), signal)
  const path = '/app/installations/' + c.installationId
  const current = checked(installation, await app(path))
  requireEvidence(
    current.id === c.installationId &&
      current.app_id === options.appId &&
      current.account.login === c.owner,
  )
  requireEvidence(
    Object.entries(current.permissions).every(
      ([key, v]) => Object.hasOwn(allowed, key) && (allowed[key] === 'write' || v === 'read'),
    ),
  )
  const requested = permissions[action]
  requireEvidence(
    Object.entries(requested).every(
      ([key, v]) => current.permissions[key] === 'write' || current.permissions[key] === v,
    ),
  )
  const token = checked(
    tokenResponse,
    await app(path + '/access_tokens', 'POST', {
      repository_ids: [c.repositoryId],
      permissions: requested,
    }),
  )
  checkRepo(c, token.repositories[0])
  const expected: Readonly<Record<string, string>> = { metadata: 'read', ...requested }
  requireEvidence(Object.entries(token.permissions).every(([key, v]) => expected[key] === v))
  requireEvidence(Object.entries(requested).every(([key, v]) => token.permissions[key] === v))
  const expiry = Date.parse(token.expires_at)
  const remaining = expiry - (options.now ?? Date.now)()
  requireEvidence(remaining > 0 && remaining <= 3_600_000)
  const call = api(options, token.token, signal, expiry)
  const prefix = '/repos/' + c.owner + '/' + c.repo
  return (path, method, body, limit) =>
    call(path === '/graphql' ? path : prefix + path, method, body, limit)
}
