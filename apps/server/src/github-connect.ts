import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { GithubGuest, GithubManifest } from '@crawlfoundry/contracts/repository'
import { addresses, Fault } from '@crawlfoundry/core'
import type { GithubConnection } from '@crawlfoundry/core/github-forge'
import type { z } from 'zod'
import { callback } from './github-runtime-http.ts'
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
  more: boolean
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
  const guests = new Map<string, Guest>()
  const at = (path: string) => addresses.appUrl(origin, path)

  function tidy() {
    for (const [key, row] of guests) if (now() - row.created >= guestLifetime) guests.delete(key)
    for (const [key, row] of steps)
      if (now() - row.created >= (row.place || row.kind === 'register' ? lifetime : guestLifetime))
        steps.delete(key)
  }
  function open(kind: Kind, owner: string, row: Pick<Step, 'place' | 'more' | 'hint'>) {
    tidy()
    // A new attempt replaces the open one of the same person.
    for (const [key, step] of steps) if (step.kind === kind && step.owner === owner) steps.delete(key)
    if (steps.size >= 1024) throw new Fault('rate_limited')
    const state = randomBytes(32).toString('base64url')
    const verifier = randomBytes(32).toString('base64url')
    steps.set(state, { ...row, kind, owner, created: now(), verifier })
    return { state, verifier }
  }
  // Without a state GitHub came back from its own settings.
  function find(kind: Kind, state: string | null, owner: string) {
    tidy()
    for (const [key, step] of steps)
      if (step.kind === kind && step.owner === owner && (state === null || state === key)) return key
    return null
  }
  function take(kind: Kind, args: URLSearchParams, owner: string) {
    const state = args.get('state') ?? ''
    const code = args.get('code') ?? ''
    const key = find(kind, state, owner)
    const step = key && steps.get(key)
    if (!step || args.getAll('state').length !== 1) throw new Fault('forbidden')
    steps.delete(key)
    if (args.size !== 2 || !/^[a-zA-Z0-9_-]{1,512}$/.test(code)) throw new Fault('forbidden')
    return { ...step, code }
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
    const { state } = open('install', owner, { place, more: false })
    return `https://github.com/apps/${slug}/installations/new?state=${state}`
  }
  // GitHub warns that anyone can call the setup address with any installation.
  // Only the open step of this browser counts. The number is no more than a hint.
  async function afterInstall(args: URLSearchParams, owner: string) {
    const key = find('install', args.get('state'), owner)
    const step = key && steps.get(key)
    if (!step) return null
    steps.delete(key)
    const hint = /^[1-9]\d{0,15}$/.exec(args.get('installation_id') ?? '')?.[0]
    return authorizeUrl(owner, { place: step.place, more: false, hint: hint ? Number(hint) : undefined })
  }

  return {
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
    ): Promise<z.infer<typeof GithubManifest>> {
      if (await profile()) throw new Fault('conflict')
      const { state } = open('register', personal(session), { place, more: false })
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
      const { code, place } = take('register', args, personal(session))
      await call({ op: 'register', code })
      if (!(await profile())) throw new Fault('unavailable')
      return place
    },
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
      return {
        place,
        accounts,
        // Whether the account the person just chose is missing among the accepted ones.
        taken: (accepted: number[]) =>
          accounts.length > 0 &&
          (!accepted.length ||
            accounts.some((row) => row.installationId === hint && !accepted.includes(hint))),
        share: (organizationId: string, person: string, installations: number[]) =>
          call({ op: 'share', actorId, grant, organizationId, person, installations }),
        // Nothing to choose from yet: GitHub asks for account and projects.
        next: more || !accounts.length ? () => installUrl(personal(session), place) : null,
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
        find(kind, args.get('state'), id) !== null,
      begin: ({ id }: Guest) => installUrl(id, null),
      installed: (args: URLSearchParams, { id }: Guest) => afterInstall(args, id),
      async redeem(args: URLSearchParams, { id, actorId }: Guest) {
        const { code, verifier, hint } = take('authorize', args, id)
        const { accounts, grant } = await call({ op: 'choices', actorId, verifier, code })
        return {
          account:
            accounts.find((row) => row.installationId === hint) ??
            (accounts.length === 1 ? accounts[0] : undefined),
          share: (organizationId: string, person: string, installations: number[]) =>
            call({ op: 'share', actorId, grant, organizationId, person, installations }),
        }
      },
      finish(guest: Guest, state: GithubGuest['state'], account: string | null) {
        guest.view = { ...guest.view, state, account }
      },
    },
  }
}
export type GithubConnect = ReturnType<typeof createGithubConnect>
