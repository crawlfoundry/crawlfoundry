import { createSecretKey, hkdfSync, randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { z } from 'zod'
import { digest, Fault } from '@crawlfoundry/core'
import type { GithubConnection, GithubForge, GithubGrant } from '@crawlfoundry/core/github-forge'
import { createGithubConnect, type GithubConnect } from './github-connect.ts'
import type { RepositoryIntegration } from '@crawlfoundry/core/repository'
import { createGithubGrants, type GithubGrants } from './github-grant.ts'
import {
  channel,
  checkSocketDirectory,
  endpoint,
  Reply,
  results,
  type RequestCommand,
} from './github-protocol.ts'
import { bindings } from './github-runtime-site.ts'

type Context = Readonly<{ origin: string; epoch: string; connectionKey: Buffer }>
export type GithubRuntime = Readonly<{
  integration: RepositoryIntegration
  // Exactly one of the two. connect: people choose a repository themselves.
  grants?: GithubGrants
  connect?: GithubConnect
  reader: Pick<GithubForge, 'readFiles' | 'listFiles'>
}>

// Answers that grow with the accounts of a person or the websites of an organization.
const grows = ['choices', 'previews']
function caller(path: string) {
  let profile: string | null = null
  async function call<T extends RequestCommand>(
    command: T,
    authorize?: () => Promise<boolean>,
    signal?: AbortSignal,
  ): Promise<z.output<(typeof results)[T['op']]>> {
    signal?.throwIfAborted()
    const socket = createConnection(path)
    const wire = channel(socket, signal)
    try {
      // The first question of all carries no profile.
      wire.send({ profile: command.op === 'hello' ? null : profile, command })
      while (true) {
        const reply = Reply.parse(
          await wire.receive(
            command.op === 'inspect' ? 300_000 : grows.includes(command.op) ? 8_388_608 : undefined,
          ),
        )
        if ('error' in reply) throw new Fault(reply.error)
        if ('result' in reply)
          return results[command.op].parse(reply.result) as z.output<(typeof results)[T['op']]>
        if (!authorize || command.op !== 'apply') throw new Fault('unavailable')
        wire.send({ nonce: reply.authorize, allowed: (await authorize()) === true })
      }
    } catch (error) {
      if (error instanceof Fault && error.code === 'forbidden') throw error
      throw new Fault('unavailable')
    } finally {
      socket.destroy()
    }
  }
  // Every later command only counts for the profile the broker just named.
  async function hello({ origin, epoch, connectionKey }: Context) {
    const config = await call({ op: 'hello', origin, epoch })
    if (config.origin !== origin || config.epoch !== epoch || connectionKey.length !== 32)
      throw new Fault('unavailable')
    profile = digest(JSON.stringify(config))
    return config
  }
  return { call, hello }
}
export type GithubCall = ReturnType<typeof caller>['call']

function reader(call: GithubCall): GithubRuntime['reader'] {
  return {
    listFiles: (connection, signal) => call({ op: 'list', connection }, undefined, signal),
    readFiles: (connection, commit, paths, signal) =>
      call({ op: 'files', connection, commit, paths: [...paths] }, undefined, signal),
  }
}

function forge(call: GithubCall): Omit<RepositoryIntegration['forge'], 'verifyInstallation'> {
  return {
    detectProject: (connection, signal) => call({ op: 'detect', connection }, undefined, signal),
    readVersion: (connection) => call({ op: 'version', connection }),
    async inspectResult(connection, runId, proposal, draft) {
      const request = { op: 'inspect' as const, connection, runId, proposal, ...(draft && { draft }) }
      try {
        return await call({ ...request, versions: true })
      } catch (error) {
        // Only a read may retry the previous command shape during rollout.
        if (!(error instanceof Fault && error.code === 'unavailable')) throw error
        return call(request)
      }
    },
    readPull: (connection, runId, pullNumber) => call({ op: 'pull', connection, runId, pullNumber }),
    readPreview: (connection, head) => call({ op: 'preview', connection, head }),
    readDeployment: (connection, head) => call({ op: 'deployment', connection, head }),
    applyApproved: (connection, change, authorize, draft) =>
      call({ op: 'apply', connection, change, ...(draft && { draft }) }, authorize),
    reconcile: (connection, change) => call({ op: 'recover', connection, change }),
  }
}

// Only a one-use receipt crosses the local repository service boundary.
// OAuth user tokens never leave the broker.
function receipts() {
  const open = new WeakMap<GithubGrant, GithubConnection>()
  return {
    issue: (connection: GithubConnection, actorId: string, state: string) => {
      const receipt = Object.freeze({ actorId, state, userToken: '' })
      open.set(receipt, { ...connection })
      return receipt
    },
    verifyInstallation: (c: GithubConnection, grant: GithubGrant) => {
      if (!isDeepStrictEqual(open.get(grant), c) || !open.delete(grant))
        return Promise.reject(new Fault('forbidden'))
      return Promise.resolve()
    },
  }
}

function secrets({ connectionKey, epoch, origin }: Context, ...parts: (string | number)[]) {
  return (use: string) =>
    createSecretKey(
      Buffer.from(
        hkdfSync(
          'sha256',
          connectionKey,
          epoch,
          JSON.stringify(['crawl-foundry/github/v1', origin, ...parts, use]),
          32,
        ),
      ),
    )
}

export async function githubClient(context: Context, path: string): Promise<GithubRuntime> {
  const { origin } = context
  const { call, hello } = caller(path)
  const config = await hello(context)
  if (!('repositories' in config)) throw new Fault('unavailable')
  const { appId, clientId, repositories } = config
  const lookup = bindings(repositories, [origin])
  const derive = secrets(context, appId, clientId)
  const proofs = receipts()
  const grants = createGithubGrants({
    origin,
    clientId,
    stateKey: derive('oauth'),
    async verify({ connection, actorId, verifier, state }, code) {
      await call({ op: 'verify', connection, actorId, verifier, code })
      return proofs.issue(connection, actorId, state)
    },
  })
  return {
    grants: {
      ...grants,
      begin(target, actor) {
        lookup(target.connection)
        return grants.begin(target, actor)
      },
    },
    reader: reader(call),
    integration: {
      approvalKey: derive('approval'),
      readFiles: reader(call).readFiles,
      grantInstallation: grants.grantInstallation,
      previewOrigin(c) {
        const value = lookup(c).previewOrigin
        if (!value) throw new Fault('forbidden')
        return value
      },
      checkSite: (check) => call({ op: 'check', check }).catch(() => null),
      forge: { ...forge(call), verifyInstallation: proofs.verifyInstallation },
    },
  }
}

// The broker may start later than the application or restart on its own. The
// application then says that GitHub is off instead of refusing to start.
export function githubStoreClient(context: Context, path: string): GithubRuntime {
  const { call, hello } = caller(path)
  const proofs = receipts()
  async function profile() {
    const config = await hello(context)
    if ('repositories' in config) throw new Fault('unavailable')
    return config.app
  }
  const ready: GithubCall = async (command, authorize, signal) => {
    await (known ??= profile().catch(forget))
    return call(command, authorize, signal)
  }
  let known: Promise<unknown> | undefined
  function forget(error: unknown): never {
    known = undefined
    throw error
  }
  const connect = createGithubConnect({
    origin: context.origin,
    call: ready,
    profile: () => {
      const next = profile()
      known = next.catch(forget)
      known.catch(() => undefined)
      return next
    },
  })
  // An agent treats a lost connection like a website without a project and hands in an
  // instruction only, instead of asking again and again.
  const unlessLost = <T>(connection: GithubConnection, read: Promise<T>) =>
    read.catch(async (error: unknown) => {
      throw (await connect.lost(connection)) ? new Fault('not_found') : error
    })
  const files = reader(ready)
  return {
    connect,
    reader: {
      listFiles: (c, signal) => unlessLost(c, files.listFiles(c, signal)),
      readFiles: (c, commit, paths, signal) => unlessLost(c, files.readFiles(c, commit, paths, signal)),
    },
    integration: {
      approvalKey: secrets(context, 'store')('approval'),
      readFiles: files.readFiles,
      listed: true,
      // The service compares the project with the ones confirmed for this organization.
      async grantInstallation(connection, actorId) {
        await ready({ op: 'bind', connection })
        return proofs.issue(connection, actorId, randomUUID())
      },
      previewOrigin: () => null,
      checkSite: (check) => ready({ op: 'check', check }).catch(() => null),
      async release(workspaceId) {
        await ready({ op: 'unbind', workspaceId })
      },
      async protect(connection, secret) {
        await ready({ op: 'protect', connection, secret })
      },
      previews: (organizationId) => ready({ op: 'previews', organizationId }),
      forge: { ...forge(ready), verifyInstallation: proofs.verifyInstallation },
    },
  }
}

export async function githubRuntime(
  context: Context,
  env: NodeJS.ProcessEnv = process.env,
): Promise<GithubRuntime | undefined> {
  if (env.CF_GITHUB_APP === undefined && env.CF_GITHUB_QUARANTINE === undefined) return
  try {
    if (
      env.CF_GITHUB_APP !== '1' ||
      env.CF_GITHUB_QUARANTINE !== undefined ||
      !process.getuid?.() ||
      process.getuid() === 10001
    )
      throw new Fault('unavailable')
    await lstat(join(env.CF_SECRET_DIR ?? '/run/secrets', 'github-app')).then(
      () => {
        throw new Fault('unavailable')
      },
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      },
    )
    await checkSocketDirectory()
    if (env.CF_GITHUB_STORE !== undefined) {
      if (env.CF_GITHUB_STORE !== '1') throw new Fault('unavailable')
      return githubStoreClient(context, endpoint)
    }
    const socket = await lstat(endpoint)
    if (
      !socket.isSocket() ||
      socket.uid !== 10001 ||
      socket.gid !== 10001 ||
      (socket.mode & 0o7777) !== 0o660
    )
      throw new Fault('unavailable')
    return await githubClient(context, endpoint)
  } catch {
    throw new Error('Invalid GitHub App configuration')
  }
}
