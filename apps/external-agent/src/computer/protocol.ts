import { z } from 'zod'

// Protocol between this computer and Crawl Foundry, see docs/external-agent.md.
export const release = '1.0.0'
export const ProgramId = z.enum(['claude', 'codex', 'gemini'])
export type ProgramId = z.infer<typeof ProgramId>
export const Platform = z.enum(['windows', 'macos', 'linux'])
const id = z.uuid()

export const Paired = z.object({
  computerId: id,
  key: z.string().regex(/^cfc_[0-9a-f]{64}$/),
  expiresAt: z.int().positive(),
  program: ProgramId,
  language: z.enum(['de', 'en']),
  team: z.string().max(200),
  // A subscription is a preview that the installation has to switch on.
  subscription: z.boolean(),
})
export const ProblemCode = z.enum(['signed_out', 'limit', 'outdated', 'blocked', 'preview', 'error'])
export type ProblemCode = z.infer<typeof ProblemCode>
export const SignIn = z.strictObject({
  state: z.enum(['in', 'out', 'unknown']),
  method: z.enum(['subscription', 'key', 'other']).nullable(),
  until: z.int().positive().nullable(),
})
export type SignIn = z.infer<typeof SignIn>
export const unknownSignIn: SignIn = { state: 'unknown', method: null, until: null }
// The only facts about the provider account that may leave the agent container.
// Strict objects refuse anything else, such as an address or a plan name.
export const Status = z.strictObject({
  signIn: SignIn,
  problem: z.strictObject({ code: ProblemCode, until: z.int().positive().nullable() }).nullable(),
})
export type Status = z.infer<typeof Status>
export const Run = z.object({
  runId: id,
  generation: z.int().positive(),
  leaseUntil: z.int().positive(),
  agent: z.string().max(120),
  role: z.enum(['strategist', 'watcher', 'maker', 'reviewer']),
  model: z
    .string()
    .regex(/^[A-Za-z0-9][\w.:/[\]-]{0,99}$/)
    .nullable(),
  system: z.string().max(200_000),
  input: z.string().max(400_000),
  tools: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/),
        description: z.string().max(4000),
        parameters: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1)
    .max(40),
  limits: z.object({ rounds: z.int().min(1).max(60), runMs: z.int().min(1000).max(3_600_000) }),
})
export type Run = z.infer<typeof Run>
export const Beat = z.object({
  run: Run.nullable(),
  stop: z.boolean(),
  key: Paired.shape.key.nullable(),
  subscription: z.boolean(),
})
export const ToolReply = z.object({ content: z.string().max(400_000), finish: z.boolean() })
export const Failure = z.enum([
  'device_signed_out',
  'device_limit',
  'device_outdated',
  'device_blocked',
  'device_preview',
  'device_lost',
  'device_error',
])
export type Failure = z.infer<typeof Failure>
export const RunEnd = z.strictObject({
  outcome: z.enum(['completed', 'failed', 'stopped']),
  failure: Failure.nullable(),
  summary: z.string().max(4000),
  tokens: z.strictObject({ input: z.int().min(0), output: z.int().min(0) }),
})
export type RunEnd = z.infer<typeof RunEnd>

// Common shapes of provider credentials. The bridge cannot know the real
// value, because it never sees it. This is the third line of defence.
const shapes = [
  /sk-[A-Za-z0-9_-]{20,}/,
  /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/,
  /AIza[\w-]{30,}/,
  /ya29\.[\w-]{20,}/,
  /"(refresh|access|id)_?token"/i,
  /cfc_[0-9a-f]{20,}/,
]
export const looksSecret = (text: string) => shapes.some((shape) => shape.test(text))
