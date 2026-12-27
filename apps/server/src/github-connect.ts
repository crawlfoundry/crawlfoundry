import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { GithubAccount, GithubGuest, GithubManifest } from '@crawlfoundry/contracts/repository'
import { addresses, Fault } from '@crawlfoundry/core'
import type { GithubConnection } from '@crawlfoundry/core/github-forge'
import type { z } from 'zod'
import { authorizationCode, callback } from './github-runtime-http.ts'
import type { GithubCall } from './github-runtime.ts'
import type { StoreProfile } from './github-protocol.ts'
import type { repositorySession } from './routes/repository.ts'

export const registered = '/api/v1/github/registered'
export const installed = '/api/v1/github/installed'

type Session = Awaited<ReturnType<typeof repositorySession>>
// Where a person started and returns to, with the rights they had there.
export type Place = { workspaceId: WorkspaceId; stamp: string; from?: 'settings' | undefined }
type Kind = 'register' | 'install' | 'authorize'
type Step = {
  kind: Kind
  // One browser: a session with its person, or the customer behind an opened link.
  owner: string
  created: number
  verifier: string
  place: Place | null
  // Choose accounts and projects at GitHub after this sign-in.
  more?: boolean | undefined
  // A customer will share the project, so the new app is not installed right away.
  customer?: boolean | undefined
  // The installation GitHub named. It only counts once GitHub lists it as well.
  hint?: number | undefined
}
// A customer who opened a link. The secret itself stays with the customer.
type Guest = {
  id: string
  actorId: string
  digest: string
  created: number
  view: GithubGuest
  pending?: { account: GithubAccount; grant: string; until: number }
}
const lifetime = 600_000
// A customer may have to find the right GitHub login first.
export const guestLifetime = 3_600_000

const personal = ({ sessionId, subject }: Pick<Session, 'sessionId' | 'subject'>) =>
  JSON.stringify([sessionId, subject])

// Browser steps with GitHub. Every step belongs to one browser, one website and
// one use. A restart asks the person to start again, nothing is stored.
export function createGithubConnect(config: {
  origin: string
  call: GithubCall
  profile: () => Promise<StoreProfile['app']>
  now?: () => number
}) {
  const { origin, call, profile, now = Date.now } = config
  const steps = new Map<string, Step>()
  // Where a step started, kept a little longer to name the result there. It never
  // completes a step.
  const destinations = new Map<string, { owner: string; place: Place | null; created: number }>()
  const guests = new Map<string, Guest>()
  const at = (path: string) => addresses.appUrl(origin, path)

  function tidy() {
    for (const rows of [guests, destinations])
      for (const [key, row] of rows) if (now() - row.created >= guestLifetime) rows.delete(key)
    for (const guest of guests.values()) {
      if (guest.pending && now() >= guest.pending.until) {
        delete guest.pending
        const { organization, domain } = guest.view
        guest.view = { organization, domain, account: null, state: 'failed' }
      }
    }
    for (const [key, row] of steps)
      if (now() - row.created >= (row.place || row.kind === 'register' ? lifetime : guestLifetime))
        steps.delete(key)
  }
  function open(kind: Kind, owner: string, row: Pick<Step, 'place' | 'more' | 'customer' | 'hint'>) {
    tidy()
    // A new attempt replaces the open one of the same person.
    for (const [key, step] of steps) if (step.kind === kind && step.owner === owner) steps.delete(key)
    if (steps.size >= 1024) throw new Fault('rate_limited')
    const state = randomBytes(32).toString('base64url')
    const verifier = randomBytes(32).toString('base64url')
    steps.set(state, { ...row, kind, owner, created: now(), verifier })
    if (row.place || kind === 'register') {
      if (destinations.size >= 1024) destinations.delete(destinations.keys().next().value!)
      destinations.set(state, { owner, place: row.place, created: now() })
    }
    return { state, verifier }
  }
  // GitHub drops the state on the way through its own settings: after a changed
  // selection and for an account that already has the app. Then the open installation
  // of this person counts. Every other step needs its state.
  function find(kind: Kind, args: URLSearchParams, owner: string) {
    tidy()
    const state = args.get('state')
    for (const [key, step] of steps)
      if (
        step.kind === kind &&
        step.owner === owner &&
        (state === key || (state === null && kind === 'install'))
      )
        return key
    return null
  }
  function take(kind: 'register' | 'authorize', args: URLSearchParams, owner: string) {
    const key = find(kind, args, owner)
    const step = key && steps.get(key)
    if (!step) throw new Fault('forbidden')
    steps.delete(key)
    return { ...step, code: authorizationCode(args) }
  }
  async function app() {
    const current = await profile()
    if (!current) throw new Fault('unavailable')
    return current
  }
  async function authorizeUrl(
    owner: string,
    row: Pick<Step, 'place' | 'more' | 'hint'>,
    chooser = false,
  ) {
    const { clientId } = await app()
    const { state, verifier } = open('authorize', owner, row)
    const url = new URL('https://github.com/login/oauth/authorize')
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: at(callback),
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      // Several logins in one browser: GitHub asks which one to use.
      ...(chooser && { prompt: 'select_account' }),
    }).toString()
    return url.href
  }
  async function installUrl(owner: string, place: Place | null) {
    const { slug } = await app()
    const { state } = open('install', owner, { place })
    return `https://github.com/apps/${slug}/installations/new?state=${state}`
  }
  // GitHub warns that anyone can call the setup address with any installation.
  // Only the open step of this browser counts. The number is no more than a hint.
  async function afterInstall(args: URLSearchParams, owner: string) {
    // The owner of the GitHub organization has to agree first. There is no number yet.
    const requested = args.get('setup_action') === 'request'
    const hint = /^[1-9]\d{0,14}$/.exec(args.get('installation_id') ?? '')?.[0]
    const key = find('install', args, owner)
    const step = key && steps.get(key)
    if (!step && args.has('state')) throw new Fault('forbidden')
    if (requested) {
      if (key) steps.delete(key)
      return { state: 'requested' as const }
    }
    // The person changed the selection at GitHub without starting here. Nothing to link.
    if (!step) return { state: 'saved' as const }
    if (!hint) throw new Fault('forbidden')
    steps.delete(key)
    return { url: await authorizeUrl(owner, { place: step.place, hint: Number(hint) }) }
  }

  return {
    // Only names the result where the person started, or last started without a state. null is
    // the window of the operator, undefined nothing that is known here.
    destination(args: URLSearchParams, session: Session) {
      tidy()
      const state = args.get('state')
      const own = [...destinations].filter(([, row]) => row.owner === personal(session))
      return own.findLast(([key]) => state === null || state === key)?.[1].place
    },
    async service() {
      return profile().then(
        (current) => (current ? ('ready' as const) : ('setup' as const)),
        () => 'off' as const,
      )
    },
    // A connection or accounts of an earlier setup, whose keys this service does not
    // have. A silent service proves nothing.
    lost: (connection: GithubConnection) =>
      call({ op: 'bound', connection }).then(
        (bound) => !bound,
        () => false,
      ),
    missing: (organizationId: string, installations: number[]): Promise<number[]> =>
      installations.length
        ? call({ op: 'known', organizationId, installations }).then(
            (known) => installations.filter((id) => !known.includes(id)),
            () => [],
          )
        : Promise.resolve([]),
    // The operator confirms a prepared app on GitHub. Nothing has to be copied.
    async register(
      session: Session,
      account: string | undefined,
      place: Place | null,
      customer?: boolean,
    ): Promise<z.infer<typeof GithubManifest>> {
      if (await profile()) throw new Fault('conflict')
      const { state } = open('register', personal(session), { place, customer })
      const base = account
        ? `https://github.com/organizations/${account}/settings/apps/new`
        : 'https://github.com/settings/apps/new'
      const manifest = {
        // App names are unique on GitHub and at most 34 characters long.
        name: 'Crawl Foundry ' + randomBytes(4).toString('hex'),
        url: origin,
        redirect_url: at(registered),
        callback_urls: [at(callback)],
        setup_url: at(installed),
        setup_on_update: true,
        // Agencies connect repositories in the accounts of their customers.
        public: true,
        default_events: [],
        default_permissions: {
          metadata: 'read',
          contents: 'write',
          pull_requests: 'write',
          checks: 'read',
          statuses: 'read',
          deployments: 'read',
        },
      }
      return { url: base + '?state=' + state, manifest: JSON.stringify(manifest) }
    },
    async registered(args: URLSearchParams, session: Session) {
      const { code, place, customer } = take('register', args, personal(session))
      await call({ op: 'register', code })
      if (!(await profile())) throw new Fault('unavailable')
      return { place, customer }
    },
    // A new app is installed nowhere, so nobody has to sign in first.
    install: (session: Session, place: Place) => installUrl(personal(session), place),
    // add: another account or more projects. GitHub first asks which login to use.
    begin: (session: Session, place: Place, add: boolean) =>
      authorizeUrl(personal(session), { place, more: add }, add),
    installed: (args: URLSearchParams, session: Session) => afterInstall(args, personal(session)),
    // What GitHub lists for this person, and where the browser goes next.
    async redeem(args: URLSearchParams, session: Session) {
      const { code, verifier, place, more, hint } = take('authorize', args, personal(session))
      if (!place) throw new Fault('forbidden')
      const actorId = session.subject
      const { accounts, grant } = await call({ op: 'choices', actorId, verifier, code })
      let added = false
      return {
        place,
        accounts,
        // GitHub does not list the installation the person comes from.
        missing: hint !== undefined && !accounts.some((row) => row.installationId === hint),
        // Whether the account the person just chose is missing among the accepted ones.
        taken: (accepted: number[]) =>
          accounts.length > 0 &&
          (!accepted.length ||
            accounts.some((row) => row.installationId === hint && !accepted.includes(hint))),
        share: async (organizationId: string, person: string, installations: number[]) => {
          const known = await call({ op: 'known', organizationId, installations })
          added = known.length < installations.length
          return call({ op: 'share', actorId, grant, organizationId, person, installations })
        },
        // GitHub asks for account and projects, unless this sign-in already brought an
        // account installed before. For that one GitHub only shows its settings.
        next: () => (!accounts.length || (more && !added) ? installUrl(personal(session), place) : null),
      }
    },
    release: (organizationId: string, installationId: number) =>
      call({ op: 'release', organizationId, installationId }),

    // A customer shares a project without an account here.
    guest: {
      enter(digest: string, invite: { organization: string; domain: string }) {
        tidy()
        if (guests.size >= 1024) throw new Fault('rate_limited')
        const id = randomBytes(32).toString('base64url')
        const view = { ...invite, state: 'open' as const, account: null }
        guests.set(id, { id, digest, actorId: randomUUID(), created: now(), view })
        return id
      },
      read(id: string | undefined) {
        tidy()
        return id === undefined ? undefined : guests.get(id)
      },
      // Whether this return from GitHub belongs to the customer or to a session.
      expects: (kind: 'install' | 'authorize', args: URLSearchParams, { id }: Guest) =>
        find(kind, args, id) !== null,
      begin: ({ id }: Guest) => installUrl(id, null),
      installed: (args: URLSearchParams, { id }: Guest) => afterInstall(args, id),
      async redeem(args: URLSearchParams, guest: Guest) {
        const { id, actorId } = guest
        const { code, verifier, hint } = take('authorize', args, id)
        const { accounts, grant } = await call({ op: 'choices', actorId, verifier, code })
        const account = accounts.find((row) => row.installationId === hint)
        if (account?.all && account.projects.length) {
          guest.pending = { account, grant, until: now() + lifetime }
          guest.view = {
            ...guest.view,
            state: 'all',
            account: account.account,
            projects: account.projects.map(({ repositoryId, repo, owner, updatedAt, homepageHost }) => ({
              repositoryId,
              repo,
              owner,
              updatedAt,
              homepageHost,
            })),
          }
          return null
        }
        return {
          account,
          share: (organizationId: string, person: string, installations: number[]) =>
            call({ op: 'share', actorId, grant, organizationId, person, installations }),
        }
      },
      choose(guest: Guest, repositoryId: number) {
        const pending = guest.pending
        if (!pending || now() >= pending.until) throw new Fault('not_found')
        const { account, grant } = pending
        const project = account.projects.find((row) => row.repositoryId === repositoryId)
        if (!project) throw new Fault('forbidden')
        return {
          account: { ...account, projects: [project] },
          share: (organizationId: string, person: string, installations: number[]) =>
            call({
              op: 'share',
              actorId: guest.actorId,
              grant,
              organizationId,
              person,
              installations,
              repositoryId,
            }),
        }
      },
      finish(guest: Guest, state: GithubGuest['state'], account: string | null) {
        delete guest.pending
        const { organization, domain } = guest.view
        guest.view = { organization, domain, state, account }
      },
    },
  }
}
export type GithubConnect = ReturnType<typeof createGithubConnect>
