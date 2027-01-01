import { lstat } from 'node:fs/promises'
import type { Socket } from 'node:net'
import { z } from 'zod'
import { PackageId } from '@crawlfoundry/contracts/access'
import { Instruction, ProposalId } from '@crawlfoundry/contracts/agents'
import {
  GithubAccount,
  ProjectHint,
  PreviewSecret,
  RepositoryConnection,
  RepositoryPreviews,
} from '@crawlfoundry/contracts/repository'
import {
  RepositoryDraft,
  RepositoryFiles,
  RepositoryListing,
  RepositoryPaths,
  RepositoryPermit,
} from '@crawlfoundry/contracts/repository-source'
import { Fault } from '@crawlfoundry/core'
import {
  GithubChange,
  GithubProposalSchema,
  MergeBlock,
  MergePolicy,
} from '@crawlfoundry/core/github-forge'
import { frame } from '@crawlfoundry/core/socket-frame'
import { OwnOrigin } from './github-runtime-http.ts'
import { Binding, Challenge } from './github-runtime-site.ts'
import { GithubApp } from './github-store.ts'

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
  origin: OwnOrigin,
  epoch: z.uuid(),
  appId: z.int().positive(),
  clientId: z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/),
  repositories: z.array(Binding).min(1).max(100),
})
export type Profile = z.output<typeof Profile>
// The broker keeps the app and its connections itself. Null: not registered yet.
export const StoreProfile = Profile.pick({ origin: true, epoch: true }).extend({
  app: GithubApp.pick({ appId: true, clientId: true, slug: true }).nullable(),
})
export type StoreProfile = z.output<typeof StoreProfile>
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
  deployment: deployment.nullable(),
})
const oauth = {
  actorId: z.uuid(),
  verifier: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  code: z.string().regex(/^[a-zA-Z0-9_-]{1,512}$/),
}
const Command = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('hello'), origin: OwnOrigin, epoch: z.uuid() }),
  z.strictObject({
    op: z.literal('verify'),
    connection,
    ...oauth,
  }),
  z.strictObject({ op: z.literal('register'), code: oauth.code }),
  z.strictObject({ op: z.literal('choices'), ...oauth }),
  // Keeps the listed accounts for one organization under the person who confirmed
  // them, a customer under the website of the link. The projects never travel back.
  z.strictObject({
    op: z.literal('share'),
    actorId: oauth.actorId,
    grant: z.uuid(),
    organizationId: connection.shape.organizationId,
    person: z.uuid(),
    repositoryId: connection.shape.repositoryId.optional(),
    installations: z.array(connection.shape.installationId).min(1).max(5000),
  }),
  z.strictObject({ op: z.literal('bind'), connection }),
  // Whether the service still has this connection and which of these accounts it can
  // reach. Neither asks GitHub.
  z.strictObject({ op: z.literal('bound'), connection }),
  z.strictObject({
    op: z.literal('known'),
    organizationId: connection.shape.organizationId,
    installations: z.array(connection.shape.installationId).min(1).max(5000),
  }),
  // Ends the access to one account at GitHub too.
  z.strictObject({
    op: z.literal('release'),
    organizationId: connection.shape.organizationId,
    installationId: connection.shape.installationId,
  }),
  z.strictObject({ op: z.literal('unbind'), workspaceId: connection.shape.workspaceId }),
  z.strictObject({ op: z.literal('protect'), connection, secret: PreviewSecret.nullable() }),
  z.strictObject({ op: z.literal('previews'), organizationId: connection.shape.organizationId }),
  z.strictObject({ op: z.literal('detect'), connection }),
  z.strictObject({ op: z.literal('list'), connection }),
  z.strictObject({ op: z.literal('version'), connection }),
  z.strictObject({ op: z.literal('files'), connection, commit: sha, paths: RepositoryPaths }),
  z.strictObject({
    op: z.literal('inspect'),
    versions: z.literal(true).optional(),
    connection,
    runId: z.uuid(),
    proposal: GithubProposalSchema.optional(),
    draft: RepositoryDraft.optional(),
  }),
  z.strictObject({
    op: z.literal('pull'),
    connection,
    runId: z.uuid(),
    pullNumber: z.int().positive().nullable(),
  }),
  z.strictObject({ op: z.literal('preview'), connection, head: sha }),
  z.strictObject({ op: z.literal('deployment'), connection, head: sha }),
  z.strictObject({
    op: z.literal('apply'),
    connection,
    change,
    draft: RepositoryDraft.optional(),
  }),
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
const effect = z.strictObject({
  ...pull,
  status: z.enum(['applied', 'blocked', 'acceptance_unknown']),
  reason: MergeBlock.optional(),
})
const inspection = z.strictObject({
  mergePolicy: MergePolicy.optional(),
  files: z.union([RepositoryFiles, z.tuple([])]).optional(),
  before: z.union([RepositoryFiles, z.tuple([])]).optional(),
  ...pull,
  base: sha,
  head: sha,
  diffDigest: z.string().regex(/^[0-9a-f]{64}$/),
  checks: z.enum(['passed', 'pending', 'blocked']),
  pullStatus: z.enum(['absent', 'draft', 'ready', 'closed', 'merged']),
})
export const results = {
  hello: z.union([Profile, StoreProfile]),
  verify: z.literal(true),
  register: z.literal(true),
  choices: z.strictObject({ accounts: z.array(GithubAccount).max(5000), grant: z.uuid() }),
  share: z.literal(true),
  release: z.literal(true),
  bind: z.literal(true),
  bound: z.boolean(),
  known: z.array(connection.shape.installationId).max(5000),
  unbind: z.literal(true),
  protect: z.literal(true),
  previews: RepositoryPreviews,
  detect: ProjectHint.nullable(),
  list: RepositoryListing,
  version: sha,
  files: RepositoryFiles,
  inspect: z.union([inspection, inspection.extend({ quarantined: z.literal(true) })]),
  pull: z
    .strictObject({
      status: z.enum(['open', 'closed', 'merged']),
      number: z.int().positive(),
      base: sha,
      head: sha,
      mergeCommit: sha.nullable(),
    })
    .nullable(),
  preview: deployment.nullable(),
  deployment: deployment.nullable(),
  apply: effect,
  recover: effect,
  check: z.union([z.boolean(), z.literal('cached')]).nullable(),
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
    async receive(max?: number) {
      active()
      waiting = true
      try {
        const raw = await frame(socket, deadline, max)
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
