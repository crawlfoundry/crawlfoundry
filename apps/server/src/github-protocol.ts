import { lstat } from 'node:fs/promises'
import type { Socket } from 'node:net'
import { z } from 'zod'
import { PackageId } from '@crawlfoundry/contracts/access'
import { Instruction, ProposalId } from '@crawlfoundry/contracts/agents'
import { RepositoryConnection } from '@crawlfoundry/contracts/repository'
import {
  RepositoryFiles,
  RepositoryPaths,
  RepositoryPermit,
} from '@crawlfoundry/contracts/repository-source'
import { Fault } from '@crawlfoundry/core'
import { GithubChange, GithubProposalSchema } from '@crawlfoundry/core/github-forge'
import { frame } from '@crawlfoundry/core/socket-frame'
import { HttpsOrigin } from './github-runtime-http.ts'
import { Binding, Challenge } from './github-runtime-site.ts'

export const directory = '/run/cf-github'
export const endpoint = directory + '/broker.sock'

export async function checkSocketDirectory() {
  const stat = await lstat(directory)
  if (
    process.platform !== 'linux' ||
    !stat.isDirectory() ||
    stat.uid !== 10001 ||
    stat.gid !== 10001 ||
    (stat.mode & 0o7777) !== 0o750
  )
    throw new Fault('unavailable')
}

export const Profile = z.strictObject({
  origin: HttpsOrigin,
  epoch: z.uuid(),
  appId: z.int().positive(),
  clientId: z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/),
  repositories: z.array(Binding).min(1).max(100),
})
export type Profile = z.output<typeof Profile>
const connection = RepositoryConnection
const sha = RepositoryPermit.shape.commit
const change = GithubChange.strict()
const deployment = Challenge.shape.deployment
const check = z.strictObject({
  connection,
  domain: z.string().min(1).max(253),
  purpose: Challenge.shape.purpose,
  packageId: PackageId,
  proposalId: ProposalId,
  instruction: Instruction,
  deployment,
})
const Command = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('hello'), origin: HttpsOrigin, epoch: z.uuid() }),
  z.strictObject({
    op: z.literal('verify'),
    connection,
    actorId: z.uuid(),
    verifier: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
    code: z.string().regex(/^[a-zA-Z0-9_-]{1,512}$/),
  }),
  z.strictObject({ op: z.literal('version'), connection }),
  z.strictObject({ op: z.literal('files'), connection, commit: sha, paths: RepositoryPaths }),
  z.strictObject({
    op: z.literal('inspect'),
    connection,
    runId: z.uuid(),
    proposal: GithubProposalSchema.optional(),
  }),
  z.strictObject({ op: z.literal('preview'), connection, head: sha }),
  z.strictObject({ op: z.literal('deployment'), connection, head: sha }),
  z.strictObject({ op: z.literal('apply'), connection, change }),
  z.strictObject({ op: z.literal('recover'), connection, change }),
  z.strictObject({ op: z.literal('check'), check }),
])
export type Command = z.output<typeof Command>
export type RequestCommand = z.input<typeof Command>
export const Call = z.strictObject({
  profile: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  command: Command,
})
const pull = { pullNumber: z.int().positive().nullable(), mergeCommit: sha.nullable() }
const effect = z.strictObject({ ...pull, status: z.enum(['applied', 'blocked', 'acceptance_unknown']) })
const inspection = z.strictObject({
  ...pull,
  base: sha,
  head: sha,
  diffDigest: z.string().regex(/^[0-9a-f]{64}$/),
  checks: z.enum(['passed', 'blocked']),
  pullStatus: z.enum(['absent', 'draft', 'ready', 'closed', 'merged']),
})
export const results = {
  hello: Profile,
  verify: z.literal(true),
  version: sha,
  files: RepositoryFiles,
  inspect: z.union([inspection, inspection.extend({ quarantined: z.literal(true) })]),
  preview: deployment.nullable(),
  deployment: deployment.nullable(),
  apply: effect,
  recover: effect,
  check: z.boolean(),
}
export const Prompt = z.strictObject({ authorize: z.uuid() })
export const Answer = z.strictObject({ nonce: z.uuid(), allowed: z.boolean() })
export const Reply = z.union([
  Prompt,
  z.strictObject({ result: z.unknown() }),
  z.strictObject({ error: z.enum(['forbidden', 'unavailable']) }),
])

export function channel(socket: Socket, signal?: AbortSignal) {
  const closed = new AbortController()
  const deadline = AbortSignal.any([
    closed.signal,
    AbortSignal.timeout(120_000),
    ...(signal ? [signal] : []),
  ])
  let waiting = false
  const stop = () => closed.abort()
  deadline.addEventListener('abort', () => socket.destroy(), { once: true })
  socket.on('error', stop).once('close', stop).once('end', stop)
  socket.on('data', (chunk: Buffer) => {
    if (!waiting) stop()
    // Close the read window synchronously, even when two chunks arrive
    // before the frame promise resumes.
    if (chunk.includes(10)) waiting = false
  })
  function active() {
    if (deadline.aborted || socket.destroyed || socket.readableEnded || !socket.writable)
      throw new Fault('unavailable')
  }
  return {
    active,
    signal: deadline,
    async receive() {
      active()
      waiting = true
      try {
        const raw = await frame(socket, deadline)
        const value: unknown = JSON.parse(raw)
        if (JSON.stringify(value) !== raw) throw new Fault('unavailable')
        return value
      } finally {
        waiting = false
      }
    },
    send(value: unknown) {
      active()
      socket.write(JSON.stringify(value) + '\n')
    },
  }
}
