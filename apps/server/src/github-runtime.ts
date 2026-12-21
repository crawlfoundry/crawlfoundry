import { createSecretKey, hkdfSync } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { z } from 'zod'
import { digest, Fault } from '@crawlfoundry/core'
import type { GithubConnection, GithubForge, GithubGrant } from '@crawlfoundry/core/github-forge'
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
  grants: GithubGrants
  reader: Pick<GithubForge, 'readFiles'>
}>

export async function githubClient(context: Context, path: string): Promise<GithubRuntime> {
  const { origin, epoch } = context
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
      wire.send({ profile, command })
      while (true) {
        const reply = Reply.parse(await wire.receive())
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
  const config = await call({ op: 'hello', origin, epoch })
  if (config.origin !== origin || config.epoch !== epoch || context.connectionKey.length !== 32)
    throw new Fault('unavailable')
  profile = digest(JSON.stringify(config))
  const { appId, clientId, repositories } = config
  const lookup = bindings(repositories, [origin])
  const derive = (use: string) =>
    createSecretKey(
      Buffer.from(
        hkdfSync(
          'sha256',
          context.connectionKey,
          epoch,
          JSON.stringify(['crawl-foundry/github/v1', origin, appId, clientId, use]),
          32,
        ),
      ),
    )
  // Only a one-use receipt crosses the local repository service boundary.
  // OAuth user tokens never leave the broker.
  const receipts = new WeakMap<GithubGrant, GithubConnection>()
  const grants = createGithubGrants({
    origin,
    clientId,
    stateKey: derive('oauth'),
    async verify({ connection, actorId, verifier, state }, code) {
      await call({ op: 'verify', connection, actorId, verifier, code })
      const receipt = Object.freeze({ actorId, state, userToken: '' })
      receipts.set(receipt, { ...connection })
      return receipt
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
    reader: {
      readFiles: (connection, commit, paths, signal) =>
        call({ op: 'files', connection, commit, paths: [...paths] }, undefined, signal),
    },
    integration: {
      approvalKey: derive('approval'),
      grantInstallation: grants.grantInstallation,
      previewOrigin(c) {
        const value = lookup(c).previewOrigin
        if (!value) throw new Fault('forbidden')
        return value
      },
      checkSite: (check) => call({ op: 'check', check }).catch(() => false),
      forge: {
        verifyInstallation(c, grant) {
          if (!isDeepStrictEqual(receipts.get(grant), c) || !receipts.delete(grant))
            return Promise.reject(new Fault('forbidden'))
          return Promise.resolve()
        },
        readVersion: (connection) => call({ op: 'version', connection }),
        inspectResult: (connection, runId, proposal) =>
          call({ op: 'inspect', connection, runId, proposal }),
        readPreview: (connection, head) => call({ op: 'preview', connection, head }),
        readDeployment: (connection, head) => call({ op: 'deployment', connection, head }),
        applyApproved: (connection, change, authorize) =>
          call({ op: 'apply', connection, change }, authorize),
        reconcile: (connection, change) => call({ op: 'recover', connection, change }),
      },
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
