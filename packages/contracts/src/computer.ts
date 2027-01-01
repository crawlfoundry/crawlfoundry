import { z } from 'zod'
import { OrganizationId } from './access.ts'
import { AgentRole, AgentRunId } from './agents.ts'

// The own computer of an organization (docs/external-agent.md): what the
// browser sees and what the package apps/external-agent sends. No field takes
// a credential, an address or a plan of the provider account.

const at = z.int().nonnegative()
export const ComputerId = z.uuid().brand<'ComputerId'>()
export type ComputerId = z.infer<typeof ComputerId>
export const ComputerProgram = z.enum(['claude', 'codex', 'gemini'])
export type ComputerProgram = z.infer<typeof ComputerProgram>
export const ComputerPlatform = z.enum(['windows', 'macos', 'linux'])
const ComputerLanguage = z.enum(['de', 'en'])
export const ComputerProblem = z.enum(['signed_out', 'limit', 'outdated', 'blocked', 'preview', 'error'])
const SignInState = z.enum(['in', 'out', 'unknown'])
const SignInMethod = z.enum(['subscription', 'key', 'other'])
const Version = z.string().regex(/^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/)
export const ComputerModel = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9][\w.:/[\]-]{0,99}$/),
  label: z.string().min(1).max(100),
})
export type ComputerModel = z.infer<typeof ComputerModel>

// Browser ------------------------------------------------------------------------

export const ComputerState = z.enum([
  // The package still loads the program or has not reported a sign-in yet.
  'loading',
  'signed_out',
  'ready',
  'working',
  'limit',
  'outdated',
  'blocked',
  // Signed in with a subscription that this installation did not switch on.
  'preview',
  'error',
  // No sign of life for three minutes.
  'silent',
])
export type ComputerState = z.infer<typeof ComputerState>
export const Computer = z.strictObject({
  computerId: ComputerId,
  platform: ComputerPlatform,
  // The person who connected it. Null once that person has left.
  owner: z.strictObject({ name: z.string().max(200), me: z.boolean() }).nullable(),
  program: ComputerProgram,
  version: Version.nullable(),
  signIn: z.strictObject({ state: SignInState, method: SignInMethod.nullable() }),
  models: z.array(ComputerModel).max(50),
  until: at.nullable(),
  lastSeenAt: at,
  // Active agents with a fixed model that this program does not offer.
  unsuited: z.int().nonnegative(),
  state: ComputerState,
})
export type Computer = z.infer<typeof Computer>
const command = z.string().min(1).max(500)
export const ComputerView = z.strictObject({
  organizationId: OrganizationId,
  canManage: z.boolean(),
  subscription: z.boolean(),
  commands: z.strictObject({ start: command, login: command, remove: command }),
  computer: Computer.nullable(),
})
export type ComputerView = z.infer<typeof ComputerView>
export const IssueComputerCode = z.strictObject({
  program: ComputerProgram,
  language: ComputerLanguage,
  allowScheduled: z.boolean().optional(),
})
export type IssueComputerCode = z.infer<typeof IssueComputerCode>
// The command holds the one-time code. It is never stored or logged.
export const ComputerCode = z.strictObject({ command, expiresAt: at })
export const RemoveComputer = z.strictObject({ computerId: ComputerId })
export type RemoveComputer = z.infer<typeof RemoveComputer>
export const ComputerRemoved = z.strictObject({ removed: z.boolean() })

// Device -------------------------------------------------------------------------

export const PairComputer = z.strictObject({
  code: z.string().min(1).max(40),
  platform: ComputerPlatform,
  release: Version,
})
export type PairComputer = z.infer<typeof PairComputer>
const Key = z.string().regex(/^cfc_[0-9a-f]{64}$/)
export const PairedComputer = z.strictObject({
  computerId: ComputerId,
  key: Key,
  expiresAt: at,
  program: ComputerProgram,
  language: ComputerLanguage,
  team: z.string().max(200),
  subscription: z.boolean(),
})
const RunRef = z.strictObject({ runId: AgentRunId, generation: z.int().positive() })
export const ComputerBeat = z.strictObject({
  release: Version,
  program: ComputerProgram,
  version: Version.nullable(),
  signIn: z.strictObject({
    state: SignInState,
    method: SignInMethod.nullable(),
    until: at.nullable(),
  }),
  models: z.array(ComputerModel).max(50),
  problem: z.strictObject({ code: ComputerProblem, until: at.nullable() }).nullable(),
  run: RunRef.nullable(),
})
export type ComputerBeat = z.infer<typeof ComputerBeat>
// What the agent service offers. The server adds the run's identity.
export const ComputerOrder = z.strictObject({
  agent: z.string().max(120),
  role: AgentRole,
  // Null leaves the choice to the program.
  model: ComputerModel.shape.id.nullable(),
  system: z.string().max(200_000),
  input: z.string().max(400_000),
  tools: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/),
        description: z.string().max(4000),
        parameters: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1)
    .max(40),
  limits: z.strictObject({
    rounds: z.int().min(1).max(60),
    runMs: z.int().min(1000).max(3_600_000),
  }),
})
export type ComputerOrder = z.infer<typeof ComputerOrder>
export const ComputerBeatReply = z.strictObject({
  run: ComputerOrder.extend({ ...RunRef.shape, leaseUntil: at }).nullable(),
  stop: z.boolean(),
  key: Key.nullable(),
  subscription: z.boolean(),
})
export const ComputerCall = z.strictObject({
  generation: RunRef.shape.generation,
  callId: z.uuid(),
  name: z.string().min(1).max(80),
  arguments: z.record(z.string(), z.unknown()),
})
export type ComputerCall = z.infer<typeof ComputerCall>
export const ComputerReply = z.strictObject({ content: z.string().max(400_000), finish: z.boolean() })
export type ComputerReply = z.infer<typeof ComputerReply>
export const ComputerFailure = z.enum([
  'device_signed_out',
  'device_limit',
  'device_outdated',
  'device_blocked',
  'device_preview',
  'device_lost',
  'device_error',
])
export const ComputerResult = z.strictObject({
  outcome: z.enum(['completed', 'failed', 'stopped']),
  failure: ComputerFailure.nullable(),
  summary: z.string().max(4000),
  tokens: z.strictObject({ input: z.int().min(0), output: z.int().min(0) }),
})
export type ComputerResult = z.infer<typeof ComputerResult>
export const EndComputerRun = ComputerResult.extend({ generation: RunRef.shape.generation })
export type EndComputerRun = z.infer<typeof EndComputerRun>
export const ComputerEnded = z.strictObject({ ended: z.literal(true) })

// The personal starter has no access to organization computers. Without a code the command opens it again.
// The version of package.json, checked by tests/fast/ai-connect.test.ts.
export const starterPath = '/starter-0.0.7.tgz'
export function starterCommand(origin: string) {
  return `npx --yes --allow-remote=all ${origin}${starterPath}`
}
export const StarterProblem = z.enum(['signed_out', 'limit', 'outdated', 'blocked', 'error'])
export type StarterProblem = z.infer<typeof StarterProblem>
export const StarterRef = z.strictObject({ id: z.uuid(), generation: z.int().positive() })
export const StarterCode = z.strictObject({})
// The pairing command includes the installation address twice.
export const StarterPairing = ComputerCode.extend({ command: z.string().min(1).max(700) })
export const StarterPair = z.strictObject({
  keyHash: z.hex().length(64),
  platform: ComputerPlatform,
  release: z.literal(1),
})
export const StarterKey = z.strictObject({
  expiresAt: at,
  displayName: z
    .string()
    .max(400)
    .regex(/^[^@]*$/)
    .nullable(),
})
export const StarterView = z.strictObject({
  reopenCommand: command.nullable(),
  failures: z.array(
    z.strictObject({
      id: z.uuid(),
      workspaceId: z.uuid(),
      reason: z.enum(['cancelled', 'expired', 'interrupted', 'unavailable']),
    }),
  ),
  enabled: z.boolean(),
  device: z
    .strictObject({
      id: z.uuid(),
      platform: ComputerPlatform,
      seenAt: at,
      expiresAt: at,
      state: z.enum(['ready', 'working', 'offline', 'expired', ...StarterProblem.options]),
    })
    .nullable(),
  orders: z.array(
    StarterRef.extend({
      organizationId: OrganizationId,
      workspaceId: z.uuid(),
      kind: z.enum(['chat', 'text']),
      state: z.enum(['waiting', 'running']),
      expiresAt: at,
    }),
  ),
})
export const StarterControl = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('remove'), id: z.uuid() }),
  StarterRef.extend({ action: z.literal('cancel') }),
])
export const StarterTask = StarterRef.extend({
  expiresAt: at,
  system: ComputerOrder.shape.system,
  input: ComputerOrder.shape.input,
  request: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('chat'), tools: ComputerOrder.shape.tools }),
    z.strictObject({
      kind: z.literal('text'),
      schema: z.record(z.string(), z.unknown()),
      tokens: z.int().min(1).max(2048),
    }),
  ]),
})
export type StarterTask = z.infer<typeof StarterTask>
export const StarterEvent = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('chunk'), text: z.string().min(1).max(8000) }),
  z.strictObject({
    kind: z.literal('tool'),
    name: ComputerCall.shape.name,
    arguments: ComputerCall.shape.arguments,
  }),
  z.strictObject({ kind: z.literal('done'), result: z.record(z.string(), z.unknown()).nullable() }),
  z.strictObject({ kind: z.literal('failed'), reason: StarterProblem }),
])
export type StarterEvent = z.infer<typeof StarterEvent>
export const StarterMessage = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('wait'), problem: StarterProblem.nullable() }),
  StarterRef.extend({ op: z.literal('check') }),
  StarterRef.extend({ op: z.literal('event'), seq: z.int().positive().max(512), event: StarterEvent }),
])
export type StarterMessage = z.infer<typeof StarterMessage>
export const StarterResponse = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('task'), task: StarterTask.nullable() }),
  z.strictObject({ op: z.literal('stop') }),
  z.strictObject({ op: z.literal('ack'), reply: ComputerReply.nullable() }),
])
export type StarterResponse = z.infer<typeof StarterResponse>
