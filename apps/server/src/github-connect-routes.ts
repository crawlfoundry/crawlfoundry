import { Hono, type Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { validator } from 'hono/validator'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  GithubGuest,
  GithubGuestTicket,
  GithubInvite,
  GithubInviteLink,
  GithubManifest,
  GithubRegistration,
  GithubRemoval,
  GithubRemoved,
  RepositoryStart,
} from '@crawlfoundry/contracts/repository'
import { addresses, digest, Fault, reportLinks } from '@crawlfoundry/core'
import * as accounts from '@crawlfoundry/core/github-accounts'
import { repositoryScope } from '@crawlfoundry/core/repository'
import { z } from 'zod'
import {
  guestLifetime,
  installed,
  registered,
  type GithubConnect,
  type Place,
} from './github-connect.ts'
import { callback } from './github-runtime-http.ts'
import { address, publicHeaders } from './routes/public-reports.ts'
import { isOperator, repositorySession } from './routes/repository.ts'
import type { Services } from './services.ts'
import { input, respond } from './transport.ts'

const Address = z.strictObject({ url: z.url() })
const page = '/actions/setup'
const cookie = 'cf_github_guest'
const guestPage = addresses.appPaths.githubInvite()

export function githubConnectRoutes({ db, actor }: Services, connect: GithubConnect, origin: string) {
  const session = (req: Request) => repositorySession(actor, req)
  const site = (c: Context) => input(WorkspaceId, c.req.param('workspaceId'))
  const opened = new Map<string, { until: number; used: number }>()
  // A top-level return from GitHub. It carries the cookie, never a header.
  async function returning(c: Context) {
    if (c.req.method !== 'GET' || c.req.raw.headers.has('authorization')) throw new Fault('forbidden')
    const principal = await actor(c.req.raw)
    if (principal.kind !== 'session') throw new Fault('forbidden')
    return principal
  }
  const guest = (c: Context) => connect.guest.read(getCookie(c, cookie))
  // Without a valid step nothing happened. The page offers a new start.
  async function landing(c: Context, run: () => Promise<string>) {
    try {
      return c.redirect(await run(), 303)
    } catch (error) {
      if (c.req.header('sec-fetch-mode') !== 'navigate') throw error
      // A customer has no account here and never sees the sign-in page.
      const customer =
        getCookie(c, cookie) !== undefined &&
        (await returning(c).then(
          () => false,
          () => true,
        ))
      const back = customer ? guestPage : addresses.appPaths.dashboard() + '?github=failed'
      return c.redirect(back, 303)
    }
  }
  function back(principal: Parameters<typeof repositoryScope>[1], place: Place, state: string) {
    const target = '?github=' + state
    return place.from
      ? addresses.organizationPath(db, principal, place.workspaceId, '/settings/github' + target)
      : addresses.workspacePath(db, principal, place.workspaceId, page + target)
  }
  return (
    new Hono()
      .post(
        '/api/v1/operator/github',
        validator('json', (raw) => input(GithubRegistration, raw)),
        async (c) => {
          const principal = await session(c.req.raw)
          if (!(await isOperator(db, principal))) throw new Fault('forbidden')
          const { account, workspaceId, from } = c.req.valid('json')
          const place = workspaceId
            ? { ...(await repositoryScope(db, principal, workspaceId)), from }
            : null
          return respond(c, GithubManifest, await connect.register(principal, account, place), 200)
        },
      )
      .get(registered, (c) =>
        landing(c, async () => {
          const principal = await returning(c)
          if (!(await isOperator(db, principal))) throw new Fault('forbidden')
          const place = await connect.registered(new URL(c.req.url).searchParams, principal)
          return place
            ? back(principal, place, 'ready')
            : addresses.appPaths.dashboard() + '?github=ready'
        }),
      )
      .post(
        '/api/v1/workspaces/:workspaceId/repository/authorize',
        validator('json', (raw) => input(RepositoryStart, raw)),
        async (c) => {
          const principal = await session(c.req.raw)
          const { add, from } = c.req.valid('json')
          const place = { ...(await repositoryScope(db, principal, site(c))), from }
          const url = await connect.begin(principal, place, add === true)
          return respond(c, Address, { url }, 200)
        },
      )
      .get(installed, (c) =>
        landing(c, async () => {
          const args = new URL(c.req.url).searchParams
          const customer = guest(c)
          if (customer && connect.guest.expects('install', args, customer))
            return (await connect.guest.installed(args, customer)) ?? guestPage
          const url = await connect.installed(args, await returning(c))
          return url ?? addresses.appPaths.dashboard()
        }),
      )
      .get(callback, (c) =>
        landing(c, async () => {
          const args = new URL(c.req.url).searchParams
          const customer = guest(c)
          if (customer && connect.guest.expects('authorize', args, customer)) {
            const { account, share } = await connect.guest.redeem(args, customer)
            const state = await accounts.acceptInvite(db, customer.digest, account, share)
            connect.guest.finish(customer, state, account?.account ?? null)
            return guestPage
          }
          const principal = await returning(c)
          const step = await connect.redeem(args, principal)
          const { place, share, next } = step
          const accepted = await accounts.confirmAccounts(db, principal, place, step.accounts, share)
          if (next) return next()
          return back(principal, place, step.taken(accepted) ? 'taken' : 'choose')
        }),
      )
      .post(
        '/api/v1/organizations/:organizationId/github/:installationId/remove',
        validator('json', (raw) => input(GithubRemoval, raw)),
        async (c) => {
          const principal = await session(c.req.raw)
          const id = input(OrganizationId, c.req.param('organizationId'))
          const installationId = input(z.coerce.number().int().positive(), c.req.param('installationId'))
          const removal = { ...c.req.valid('json'), installationId }
          const state = await accounts.removeAccount(db, principal, id, removal, () =>
            connect.release(id, installationId),
          )
          return respond(c, GithubRemoved, { state }, 200)
        },
      )
      .post(
        '/api/v1/workspaces/:workspaceId/repository/invite',
        validator('json', (raw) => input(GithubInvite, raw)),
        async (c) => {
          const principal = await session(c.req.raw)
          if (c.req.valid('json').action === 'withdraw') {
            await accounts.withdrawInvite(db, principal, site(c))
            return respond(c, GithubInviteLink, { url: null, expiresAt: null }, 200)
          }
          if ((await connect.service()) !== 'ready') throw new Fault('unavailable')
          const { secret, expiresAt } = await accounts.createInvite(db, principal, site(c))
          const url = addresses.appUrl(origin, addresses.appPaths.githubInvite(secret))
          return respond(c, GithubInviteLink, { url, expiresAt }, 200)
        },
      )
      // From here on without a session: the page of the customer.
      .use('/api/v1/public/github/*', async (c: Context, next) => {
        publicHeaders(c)
        await next()
      })
      .post(
        '/api/v1/public/github',
        validator('json', (raw) => input(GithubGuestTicket, raw)),
        async (c) => {
          const { secret } = c.req.valid('json')
          if (secret === undefined) {
            const known = guest(c)
            if (!known) throw new Fault('not_found')
            return respond(c, GithubGuest, known.view, 200)
          }
          if (!reportLinks.spend(opened, address(c), 60, 60_000, Date.now()))
            throw new Fault('rate_limited', { retryAfter: 60 })
          const { organization, domain } = await accounts.openInvite(db, secret)
          const id = connect.guest.enter(digest(secret), { organization, domain })
          setCookie(c, cookie, id, {
            path: '/api/v1',
            httpOnly: true,
            sameSite: 'Lax',
            secure: origin.startsWith('https:'),
            maxAge: guestLifetime / 1000,
          })
          return respond(c, GithubGuest, { organization, domain, state: 'open', account: null }, 200)
        },
      )
      .post('/api/v1/public/github/start', async (c) => {
        const known = guest(c)
        if (!known) throw new Fault('not_found')
        return respond(c, Address, { url: await connect.guest.begin(known) }, 200)
      })
  )
}
