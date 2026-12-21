import { createPrivateKey, createSecretKey, randomBytes, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { isAbsolute, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { z } from 'zod'
import { digest, Fault } from '@crawlfoundry/core'
import { createGithubForge, createGithubState } from '@crawlfoundry/core/github-forge'
import { Answer, Call, channel, Profile, results, type Command } from './github-protocol.ts'
import { githubQuarantine } from './github-quarantine.ts'
import { exchange, githubTransport, pinnedHttps, type Exchange } from './github-runtime-http.ts'
import { bindings, Relay, siteCheck } from './github-runtime-site.ts'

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
  profile: Profile
  perform(
    command: Exclude<Command, { op: 'hello' }>,
    authorize: () => Promise<boolean>,
    signal: AbortSignal,
  ): Promise<unknown>
}

export async function githubBroker(
  context: { origin: string; epoch: string },
  env: NodeJS.ProcessEnv,
  network: Exchange = pinnedHttps,
): Promise<Broker> {
  try {
    if (env.CF_GITHUB_APP !== '1') throw new Fault('unavailable')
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
    const key = createPrivateKey(config.privateKey)
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
      throw new Fault('unavailable')
    const connectionKey = randomBytes(32)
    const stateKey = createSecretKey(connectionKey)
    const quarantine = await githubQuarantine({ origin, epoch, connectionKey }, env)
    return {
      profile: Profile.parse({ origin, epoch, appId, clientId, repositories }),
      async perform(command, authorize, signal) {
        const send: Exchange = (request, limit) => {
          signal.throwIfAborted()
          return network(
            new Request(request, { signal: AbortSignal.any([signal, request.signal]) }),
            limit,
          )
        }
        if (command.op === 'check') return siteCheck(lookup, relay, send)(command.check)
        const c = command.connection
        lookup(c)
        if (readOnly && !['verify', 'version', 'files'].includes(command.op))
          throw new Fault('forbidden')
        const forge = createGithubForge({
          appId,
          botId,
          stateKey,
          privateKey: () => Promise.resolve(key),
          transport: githubTransport('api', send),
          ...(quarantine && { quarantine }),
        })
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
          case 'version':
            return forge.readVersion(c)
          case 'files':
            return forge.readFiles(c, command.commit, command.paths, signal)
          case 'inspect':
            return forge.inspectResult(c, command.runId, command.proposal)
          case 'preview':
            return forge.readPreview(c, command.head)
          case 'deployment':
            return forge.readDeployment(c, command.head)
          case 'apply':
            return forge.applyApproved(c, command.change, authorize)
          case 'recover':
            return forge.reconcile(c, command.change)
        }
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
    wire.send({ result: results[command.op].parse(result) })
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
  const profileId = digest(JSON.stringify(broker.profile))
  const server = createServer((socket) => {
    serve(socket, broker, profileId).catch(() => socket.destroy())
  })
  server.maxConnections = 16
  return server
}
