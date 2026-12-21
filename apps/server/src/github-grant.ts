import { createHash, createHmac, randomBytes, type KeyObject } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { RepositoryChange } from '@crawlfoundry/contracts/repository'
import { addresses, Fault } from '@crawlfoundry/core'
import { createGithubState } from '@crawlfoundry/core/github-forge'
import { repositoryService, type RepositoryIntegration } from '@crawlfoundry/core/repository'
import { callback } from './github-runtime-http.ts'
import { repositorySession } from './routes/repository.ts'
import type { Services } from './services.ts'
import { input, respond } from './transport.ts'

const lifetime = 600_000
const start = z.strictObject({ url: z.url() })
type Prepared = Awaited<ReturnType<ReturnType<typeof repositoryService>['prepare']>>
type Pending = Prepared & { created: number; state: string; verifier: string }
type Session = Awaited<ReturnType<typeof repositorySession>>
type Config = Readonly<{
  origin: string
  clientId: string
  stateKey: KeyObject
  now?: () => number
  verify(
    pending: Pick<Pending, 'connection' | 'verifier' | 'actorId' | 'state'>,
    code: string,
  ): ReturnType<RepositoryIntegration['grantInstallation']>
}>

export type GithubGrants = ReturnType<typeof createGithubGrants>
export function createGithubGrants(config: Config) {
  const { origin, clientId, stateKey, now = Date.now } = config
  const address = URL.parse(origin)
  if (
    !address ||
    address.origin !== origin ||
    (address.protocol !== 'https:' &&
      !(address.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(address.hostname))) ||
    !/^[a-zA-Z0-9._-]{1,128}$/.test(clientId) ||
    stateKey.type !== 'secret' ||
    (stateKey.symmetricKeySize ?? 0) < 32
  )
    throw new Fault('unavailable')
  const redirect = addresses.appUrl(origin, callback)
  // Only an opaque MAC leaves this process. A restart or a different replica
  // requires a new authorization. No durable bearer tokens or replay window.
  const pending = new Map<string, Pending>()
  const key = (p: Pending, actor: Session) =>
    createHmac('sha256', stateKey)
      .update(
        JSON.stringify([
          'github-oauth-v1',
          redirect,
          clientId,
          actor.subject,
          actor.sessionId,
          p.stamp,
          p.state,
        ]),
      )
      .digest('base64url')
  const expired = (p: Pending, at: number) => at < p.created || at - p.created >= lifetime
  function begin(target: Prepared, actor: Session) {
    const created = now()
    for (const [id, p] of pending)
      if (
        expired(p, created) ||
        (p.actorId === target.actorId && p.connection.workspaceId === target.connection.workspaceId)
      )
        pending.delete(id)
    if (pending.size >= 1024) throw new Fault('rate_limited')
    const state = createGithubState(stateKey, target.connection, target.actorId, created)
    const verifier = randomBytes(32).toString('base64url')
    const intent = { ...target, created, state, verifier }
    const id = key(intent, actor)
    pending.set(id, intent)
    const url = new URL('https://github.com/login/oauth/authorize')
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      state: id,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString()
    return { url: url.href }
  }
  function redeem(args: URLSearchParams, actor: Session) {
    const id = args.get('state') ?? ''
    const p = pending.get(id)
    if (args.getAll('state').length !== 1 || !p || id !== key(p, actor)) throw new Fault('forbidden')
    pending.delete(id)
    const code = args.get('code')
    if (expired(p, now()) || args.size !== 2 || !code || !/^[a-zA-Z0-9_-]{1,512}$/.test(code))
      throw new Fault('forbidden')
    // The repository service checks current access, the original stamp and
    // revision before calling this closure. The forge verifies the user,
    // installation and repository with GitHub before the final compare-and-set.
    let used = false
    const grantInstallation: RepositoryIntegration['grantInstallation'] = async (
      connection,
      actorId,
    ) => {
      if (
        used ||
        expired(p, now()) ||
        actorId !== p.actorId ||
        !isDeepStrictEqual(connection, p.connection)
      )
        throw new Fault('forbidden')
      used = true
      const grant = await config.verify(p, code)
      if (expired(p, now())) throw new Fault('forbidden')
      return grant
    }
    return {
      workspaceId: p.connection.workspaceId,
      change: p.input,
      expectedAccess: p.stamp,
      grantInstallation,
    }
  }
  // A direct POST cannot borrow a grant, even while a callback is in flight.
  const grantInstallation: RepositoryIntegration['grantInstallation'] = () =>
    Promise.reject(new Fault('forbidden'))
  return { begin, redeem, grantInstallation }
}

export function githubGrantRoutes(
  { db, actor }: Services,
  integration: RepositoryIntegration,
  grants: GithubGrants,
) {
  const repository = repositoryService(db, integration)
  return new Hono()
    .post(
      '/api/v1/workspaces/:workspaceId/repository/authorize',
      validator('json', (raw) => input(RepositoryChange, raw)),
      async (c) => {
        const change = c.req.valid('json')
        if (change.action !== 'connect') throw new Fault('invalid_request')
        const session = await repositorySession(actor, c.req.raw)
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        const target = await repository.prepare(session, site, change)
        return respond(c, start, grants.begin(target, session), 200)
      },
    )
    .get(callback, async (c) => {
      try {
        if (c.req.method !== 'GET' || c.req.raw.headers.has('authorization'))
          throw new Fault('forbidden')
        const session = await actor(c.req.raw)
        if (session.kind !== 'session') throw new Fault('forbidden')
        const { workspaceId, change, expectedAccess, grantInstallation } = grants.redeem(
          new URL(c.req.url).searchParams,
          session,
        )
        const active = repositoryService(db, { ...integration, grantInstallation })
        await active.change({ ...session, expectedAccess }, workspaceId, change)
        return c.redirect(await addresses.workspacePath(db, session, workspaceId, '/actions/setup'), 303)
      } catch (error) {
        if (c.req.header('sec-fetch-mode') === 'navigate')
          return c.redirect(addresses.appPaths.dashboard() + '?github=failed', 303)
        throw error
      }
    })
}
