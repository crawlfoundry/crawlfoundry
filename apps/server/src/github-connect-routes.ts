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
import { logError } from '@crawlfoundry/core/log'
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
const home = addresses.appPaths.dashboard()
const lost = home + '?github=failed'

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
  type Person = Awaited<ReturnType<typeof returning>>
  type Customer = NonNullable<ReturnType<typeof guest>>
  // Every return ends where it started and says what happened: for a customer on the
  // page of the link, for everybody else in the settings or at the website.
  async function landing(
    c: Context,
    run: (args: URLSearchParams, person: Person) => Promise<string>,
    kind?: 'install' | 'authorize',
  ) {
    const args = new URL(c.req.url).searchParams
    const customer = guest(c)
    const invited = kind && customer && connect.guest.expects(kind, args, customer)
    let person: Person | undefined
    try {
      if (invited) return c.redirect(await shared(kind, args, customer), 303)
      person = await returning(c)
      return c.redirect(await run(args, person), 303)
    } catch (error) {
      if (c.req.header('sec-fetch-mode') !== 'navigate') throw error
      // The page only offers another try, so the reason stays in the log.
      if ((invited || person) && !args.has('error')) logError('github.return_failed', error)
      if (invited) {
        connect.guest.finish(customer, 'failed', null)
        return c.redirect(guestPage, 303)
      }
      if (person) {
        const outcome = args.get('error') === 'access_denied' ? 'cancelled' : 'failed'
        const place = connect.destination(args, person)
        return c.redirect(await back(person, place, outcome).catch(() => lost), 303)
      }
      // A customer has no account here and never sees the sign-in page, not even after
      // changing the shared projects at GitHub much later.
      if (getCookie(c, cookie) !== undefined) return c.redirect(guestPage, 303)
      const stranger = error instanceof Fault && error.code === 'unauthorized'
      const saved = stranger && kind === 'install' && !args.has('state')
      return c.redirect(saved ? guestPage + '?github=saved' : lost, 303)
    }
  }
  async function shared(kind: 'install' | 'authorize', args: URLSearchParams, customer: Customer) {
    if (kind === 'install') {
      const { url } = await connect.guest.installed(args, customer)
      if (url) return url
      connect.guest.finish(customer, 'empty', null)
      return guestPage
    }
    const result = await connect.guest.redeem(args, customer)
    if (!result) return guestPage
    const { account, share } = result
    const state = await accounts.acceptInvite(db, customer.digest, account, share)
    connect.guest.finish(customer, state, account?.account ?? null)
    return guestPage
  }
  // The dashboard only without a place or for a person who lost it meanwhile.
  async function back(person: Person, place: Place | null | undefined, state: string) {
    const target = '?github=' + state
    if (place === undefined) return home + target
    if (!place) return addresses.appPaths.operatorGithub() + target
    const path = place.from
      ? await addresses.organizationPath(db, person, place.workspaceId, '/settings/github' + target)
      : await addresses.workspacePath(db, person, place.workspaceId, page + target)
    return path === home ? lost : path
  }
  return (
    new Hono()
      .post(
        '/api/v1/operator/github',
        validator('json', (raw) => input(GithubRegistration, raw)),
        async (c) => {
          const principal = await session(c.req.raw)
          if (!(await isOperator(db, principal))) throw new Fault('forbidden')
          const { account, workspaceId, from, customer } = c.req.valid('json')
          const place = workspaceId
            ? { ...(await repositoryScope(db, principal, workspaceId)), from }
            : null
          const manifest = await connect.register(principal, account, place, customer)
          return respond(c, GithubManifest, manifest, 200)
        },
      )
      .get(registered, (c) =>
        landing(c, async (args, person) => {
          if (!(await isOperator(db, person))) throw new Fault('forbidden')
          const { place, customer } = await connect.registered(args, person)
          if (!place) return back(person, null, 'ready')
          return customer ? back(person, place, 'invite') : connect.install(person, place)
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
        landing(
          c,
          async (args, person) => {
            const { url, state } = await connect.installed(args, person)
            return url ?? back(person, connect.destination(args, person), state)
          },
          'install',
        ),
      )
      .get(callback, (c) =>
        landing(
          c,
          async (args, person) => {
            const step = await connect.redeem(args, person)
            const { place, share } = step
            if (step.missing) return back(person, place, 'empty')
            const accepted = await accounts.confirmAccounts(db, person, place, step.accounts, share)
            const url = await step.next()
            return url ?? back(person, place, step.taken(accepted) ? 'taken' : 'choose')
          },
          'authorize',
        ),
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
          const ticket = c.req.valid('json')
          if ('repositoryId' in ticket) {
            const customer = guest(c)
            if (!customer) throw new Fault('not_found')
            const { account, share } = connect.guest.choose(customer, ticket.repositoryId)
            const state = await accounts.acceptInvite(db, customer.digest, account, share)
            connect.guest.finish(customer, state, account.account)
            return respond(c, GithubGuest, customer.view, 200)
          }
          const { secret } = ticket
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
