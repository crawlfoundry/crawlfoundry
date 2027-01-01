import { createPrivateKey, createSecretKey, randomBytes, randomUUID, type KeyObject } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { isAbsolute, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { z } from 'zod'
import { digest, Fault } from '@crawlfoundry/core'
import type { GithubAccount, RepositoryConnection } from '@crawlfoundry/contracts/repository'
import {
  createGithubForge,
  createGithubState,
  endInstallation,
  listAccounts,
  protectedPreview,
  sealGithubQuarantine,
  type GithubOptions,
  type GithubQuarantine,
} from '@crawlfoundry/core/github-forge'
import {
  Answer,
  Call,
  channel,
  Profile,
  results,
  StoreProfile,
  type Command,
} from './github-protocol.ts'
import { githubQuarantine } from './github-quarantine.ts'
import {
  convertManifest,
  exchange,
  githubTransport,
  pinnedHttps,
  type Exchange,
} from './github-runtime-http.ts'
import { bindings, Relay, siteCheck } from './github-runtime-site.ts'
import { directSiteCheck, lookAt, type Bypass } from './github-site-direct.ts'
import { githubStore, storeDirectory, type GithubApp, type GithubStore } from './github-store.ts'

const Configuration = Profile.extend({
  botId: z.int().positive(),
  clientSecret: z.string().regex(/^[!-~]{16,512}$/),
  privateKey: z.string().max(16384),
  relay: Relay.optional(),
})

async function mounted(env: NodeJS.ProcessEnv) {
  const path = join(env.CF_SECRET_DIR ?? '/run/secrets', 'github-app')
  if (!isAbsolute(path) || !(await lstat(path)).isFile()) throw new Fault('unavailable')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size > 131_072 ||
      (process.platform !== 'win32' && (stat.mode & 0o137) !== 0)
    )
      throw new Fault('unavailable')
    return Configuration.parse(JSON.parse(await file.readFile('utf8')))
  } finally {
    await file.close()
  }
}

type Broker = {
  profile: Profile | StoreProfile
  perform(
    command: Exclude<Command, { op: 'hello' }>,
    authorize: () => Promise<boolean>,
    signal: AbortSignal,
  ): Promise<unknown>
}

type Remote = Exclude<
  Command,
  {
    op:
      | 'hello'
      | 'check'
      | 'register'
      | 'choices'
      | 'share'
      | 'bind'
      | 'bound'
      | 'known'
      | 'unbind'
      | 'release'
      | 'protect'
      | 'previews'
  }
>
type Active = {
  origin: string
  app: Pick<GithubApp, 'appId' | 'botId' | 'clientId' | 'clientSecret'>
  key: KeyObject
  stateKey: KeyObject
  quarantine: GithubQuarantine | undefined
}

function abortable(network: Exchange, signal: AbortSignal): Exchange {
  return (request, limit) => {
    signal.throwIfAborted()
    return network(new Request(request, { signal: AbortSignal.any([signal, request.signal]) }), limit)
  }
}

function appKey(pem: string) {
  const key = createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
    throw new Fault('unavailable')
  return key
}

// Files of an agent get their seal here, for this one command. The branch is
// written only by an approved command, and only with exactly these files.
function sealed(command: Remote, prepared: GithubQuarantine | undefined) {
  const draft = 'draft' in command ? command.draft : undefined
  if (!draft) return prepared
  const key = createSecretKey(randomBytes(32))
  const source: GithubQuarantine = {
    key,
    read: (target) =>
      Promise.resolve(sealGithubQuarantine(key, target, { ...draft, checks: 'pending' })),
  }
  return source
}

function options({ app, key, stateKey }: Active, send: Exchange) {
  return {
    appId: app.appId,
    botId: app.botId,
    stateKey,
    privateKey: () => Promise.resolve(key),
    transport: githubTransport('api', send),
  }
}

async function remote(
  command: Remote,
  active: Active,
  send: Exchange,
  authorize: () => Promise<boolean>,
  signal: AbortSignal,
) {
  const c = command.connection
  const { origin, stateKey } = active
  const { clientId, clientSecret } = active.app
  const quarantine = sealed(command, active.quarantine)
  const forge = createGithubForge({ ...options(active, send), ...(quarantine && { quarantine }) })
  switch (command.op) {
    case 'verify': {
      const userToken = await exchange(
        { origin, clientId, clientSecret, transport: githubTransport('oauth', send) },
        command,
        command.code,
      )
      const { actorId } = command
      await forge.verifyInstallation(c, {
        userToken,
        actorId,
        state: createGithubState(stateKey, c, actorId, Date.now()),
      })
      return true
    }
    case 'detect':
      return forge.detectProject?.(c, signal) ?? null
    case 'version':
      return forge.readVersion(c)
    case 'list':
      return forge.listFiles(c, signal)
    case 'files':
      return forge.readFiles(c, command.commit, command.paths, signal)
    case 'inspect':
      return forge.inspectResult(c, command.runId, command.proposal)
    case 'pull':
      return forge.readPull(c, command.runId, command.pullNumber)
    case 'preview':
      return forge.readPreview(c, command.head)
    case 'deployment':
      return forge.readDeployment(c, command.head)
    case 'apply':
      return forge.applyApproved(c, command.change, authorize)
    case 'recover':
      return forge.reconcile(c, command.change)
  }
}

// Asks GitHub again instead of trusting the address in the command.
async function bypassFor(
  store: Pick<GithubStore, 'lookup' | 'bypass'>,
  { purpose, connection, deployment }: Extract<Command, { op: 'check' }>['check'],
  app: () => GithubOptions,
): Promise<Bypass | undefined> {
  store.lookup(connection)
  const secret = store.bypass(connection)
  if (purpose !== 'preview' || !deployment || !secret) return undefined
  const origin = await protectedPreview(app(), connection, deployment.head).catch(() => null)
  return origin ? { origin, secret } : undefined
}

// Looks at a preview and keeps what it finds: of one version, or the newest.
// Never fails and never takes long, because the order it follows is already done.
async function observe(
  store: GithubStore,
  connection: RepositoryConnection,
  active: Active,
  send: Exchange,
  head?: string,
) {
  const soon = AbortSignal.timeout(30_000)
  const brief = abortable(send, soon)
  const secret = store.bypass(connection)
  try {
    const origin = await protectedPreview(options(active, brief), connection, head)
    const found = origin && (await lookAt(origin, brief, soon, secret))
    if (found) await store.note(connection, found, secret)
  } catch {
    // Nobody can tell. The next preview gives another chance.
  }
}

// Another look only when the page answered differently than last time.
function surprising(store: GithubStore, connection: RepositoryConnection, readable: boolean) {
  const { state } = store.preview(connection)
  return state === null || state === 'refused' || readable !== (state !== 'protected')
}

async function check(
  store: GithubStore,
  order: Extract<Command, { op: 'check' }>['check'],
  active: () => Active,
  send: Exchange,
) {
  const { connection, purpose, deployment } = order
  const seen = await directSiteCheck(
    (c) => store.lookup(c),
    send,
    await bypassFor(store, order, () => options(active(), send)),
  )(order)
  if (
    purpose === 'preview' &&
    deployment &&
    connection.access === 'merge' &&
    surprising(store, connection, seen !== null)
  )
    await observe(store, connection, active(), send, deployment.head)
  return seen
}

// A guest confirms only the project picked from the broker's own list.
function sharedProjects(accounts: GithubAccount[], repositoryId: number | undefined) {
  if (repositoryId === undefined) return accounts
  const account = accounts[0]
  const project = account?.projects.find((row) => row.repositoryId === repositoryId)
  if (!account || accounts.length !== 1 || !project) throw new Fault('forbidden')
  return [{ ...account, projects: [project] }]
}

// The operator registers the app in the browser, people connect their own
// repositories. Nobody edits a file and no secret leaves this process.
async function storeBroker(
  context: { origin: string; epoch: string },
  directory: string,
  network: Exchange,
): Promise<Broker> {
  const { origin, epoch } = context
  const store = await githubStore(directory, context)
  const stateKey = createSecretKey(randomBytes(32))
  const grants = new Map<string, { actorId: string; created: number; accounts: GithubAccount[] }>()
  const active = (): Active => {
    const app = store.app()
    if (!app) throw new Fault('unavailable')
    return { origin, app, key: appKey(app.privateKey), stateKey, quarantine: undefined }
  }
  const tidy = () => {
    for (const [id, grant] of grants) if (Date.now() - grant.created >= 600_000) grants.delete(id)
  }
  return {
    get profile() {
      const app = store.app()
      return StoreProfile.parse({
        origin,
        epoch,
        app: app && { appId: app.appId, clientId: app.clientId, slug: app.slug },
      })
    },
    async perform(command, authorize, signal) {
      const send = abortable(network, signal)
      switch (command.op) {
        case 'register': {
          if (store.app()) throw new Fault('forbidden')
          const app = await convertManifest(command.code, githubTransport('setup', send))
          appKey(app.privateKey)
          await store.register(app)
          return true
        }
        case 'choices': {
          const current = active()
          const { clientId, clientSecret } = current.app
          const userToken = await exchange(
            { origin, clientId, clientSecret, transport: githubTransport('oauth', send) },
            { verifier: command.verifier },
            command.code,
          )
          const accounts = await listAccounts(options(current, send), userToken)
          tidy()
          if (grants.size >= 1024) throw new Fault('unavailable')
          const grant = randomUUID()
          grants.set(grant, { actorId: command.actorId, created: Date.now(), accounts })
          return { accounts, grant }
        }
        case 'share': {
          tidy()
          const grant = grants.get(command.grant)
          const accounts = grant?.accounts.filter(({ installationId }) =>
            command.installations.includes(installationId),
          )
          if (
            grant?.actorId !== command.actorId ||
            accounts?.length !== new Set(command.installations).size
          )
            throw new Fault('forbidden')
          await store.share(
            command.organizationId,
            command.person,
            sharedProjects(accounts, command.repositoryId),
          )
          return true
        }
        case 'bind': {
          const c = command.connection
          if (c.access === 'read' || !store.shared(c)) throw new Fault('forbidden')
          await createGithubForge(options(active(), send)).readVersion(c)
          await store.bind(c)
          // The settings can then ask for the secret before the first change waits.
          if (c.access === 'merge') await observe(store, c, active(), send)
          return true
        }
        case 'bound':
          return store.bound(command.connection)
        case 'known':
          return command.installations.filter((id) => store.knows(command.organizationId, id))
        case 'unbind':
          await store.unbind(command.workspaceId)
          return true
        case 'release':
          if (!store.belongs(command.organizationId, command.installationId))
            throw new Fault('forbidden')
          await endInstallation(options(active(), send), command.installationId)
          await store.forget(command.installationId)
          // A sign-in from before the removal must not bring the account back.
          for (const grant of grants.values())
            grant.accounts = grant.accounts.filter(
              ({ installationId }) => installationId !== command.installationId,
            )
          return true
        case 'protect':
          store.lookup(command.connection)
          await store.protect(command.connection, command.secret)
          if (command.secret) await observe(store, command.connection, active(), send)
          return true
        case 'previews':
          return store.previews(command.organizationId)
        case 'check':
          return check(store, command.check, active, send)
        case 'verify':
          throw new Fault('forbidden')
        case 'detect':
        case 'version':
        case 'list':
        case 'files':
        case 'inspect':
        case 'pull':
        case 'preview':
        case 'deployment':
        case 'apply':
        case 'recover':
          store.lookup(command.connection)
          if (
            command.op === 'apply' &&
            command.change.action === 'merge' &&
            !store.mayMerge(command.connection)
          )
            throw new Fault('forbidden')
          return remote(command, active(), send, authorize, signal)
      }
    },
  }
}

export async function githubBroker(
  context: { origin: string; epoch: string },
  env: NodeJS.ProcessEnv,
  network: Exchange = pinnedHttps,
  directory = storeDirectory,
): Promise<Broker> {
  try {
    if (env.CF_GITHUB_APP !== '1') throw new Fault('unavailable')
    if (env.CF_GITHUB_STORE !== undefined) {
      if (
        env.CF_GITHUB_STORE !== '1' ||
        env.CF_GITHUB_READ_ONLY !== undefined ||
        env.CF_GITHUB_QUARANTINE !== undefined
      )
        throw new Fault('unavailable')
      return await storeBroker(context, directory, network)
    }
    const config = await mounted(env)
    const readOnly = env.CF_GITHUB_READ_ONLY
    const { origin, epoch, appId, botId, clientId, clientSecret, repositories, relay } = config
    if (
      epoch !== context.epoch ||
      origin !== context.origin ||
      relay?.token === clientSecret ||
      (readOnly !== undefined &&
        (readOnly !== '1' ||
          !!relay ||
          env.CF_GITHUB_QUARANTINE !== undefined ||
          repositories.some(({ connection }) => connection.access !== 'read'))) ||
      (!relay && repositories.some(({ connection }) => connection.access === 'merge'))
    )
      throw new Fault('unavailable')
    const lookup = bindings(repositories, relay ? [origin, relay.origin] : [origin])
    const key = appKey(config.privateKey)
    const connectionKey = randomBytes(32)
    const stateKey = createSecretKey(connectionKey)
    const quarantine = await githubQuarantine({ origin, epoch, connectionKey }, env)
    return {
      profile: Profile.parse({ origin, epoch, appId, clientId, repositories }),
      async perform(command, authorize, signal) {
        const send = abortable(network, signal)
        if (command.op === 'check') return siteCheck(lookup, relay, send)(command.check)
        // Connections of a mounted file change only with the file.
        if (
          command.op === 'register' ||
          command.op === 'choices' ||
          command.op === 'share' ||
          command.op === 'release' ||
          command.op === 'bind' ||
          command.op === 'bound' ||
          command.op === 'known' ||
          command.op === 'unbind' ||
          command.op === 'protect' ||
          command.op === 'previews'
        )
          throw new Fault('forbidden')
        lookup(command.connection)
        if (readOnly && !['verify', 'version', 'list', 'files', 'detect'].includes(command.op))
          throw new Fault('forbidden')
        const app = { appId, botId, clientId, clientSecret }
        return remote(command, { origin, app, key, stateKey, quarantine }, send, authorize, signal)
      },
    }
  } catch {
    throw new Error('Invalid GitHub App configuration')
  }
}

async function serve(socket: Socket, broker: Broker, profileId: string) {
  const wire = channel(socket)
  try {
    const { profile, command } = Call.parse(await wire.receive())
    const hello = command.op === 'hello'
    if (
      hello
        ? profile !== null ||
          command.origin !== broker.profile.origin ||
          command.epoch !== broker.profile.epoch
        : profile !== profileId
    )
      throw new Fault('forbidden')
    const authorize = async () => {
      if (command.op !== 'apply') throw new Fault('forbidden')
      const nonce = randomUUID()
      wire.send({ authorize: nonce })
      const answer = Answer.parse(await wire.receive())
      // The first immediate can run in the current event-loop turn. Cross
      // the next I/O poll so an accompanying FIN, reset or extra frame wins.
      await setImmediate()
      await setImmediate()
      wire.active()
      return answer.nonce === nonce && answer.allowed
    }
    await setImmediate()
    wire.active()
    const result = hello ? broker.profile : await broker.perform(command, authorize, wire.signal)
    if (command.op === 'inspect' && !command.versions) {
      // Older readers reject unknown fields.
      const legacy: Partial<z.infer<typeof results.inspect>> = results.inspect.parse(result)
      delete legacy.before
      delete legacy.files
      delete legacy.mergePolicy
      wire.send({ result: legacy })
    } else wire.send({ result: results[command.op].parse(result) })
  } catch (error) {
    if (!wire.signal.aborted && socket.writable)
      wire.send({
        error: error instanceof Fault && error.code === 'forbidden' ? 'forbidden' : 'unavailable',
      })
  } finally {
    socket.end()
  }
}

export function githubServer(broker: Broker) {
  const server = createServer((socket) => {
    // The profile of a store changes once, when its app is registered.
    // A profile that cannot be read ends this connection, never the service.
    Promise.resolve()
      .then(() => serve(socket, broker, digest(JSON.stringify(broker.profile))))
      .catch(() => socket.destroy())
  })
  server.maxConnections = 16
  return server
}
