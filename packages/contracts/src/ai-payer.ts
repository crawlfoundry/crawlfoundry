import { z } from 'zod'
import { WorkspaceId } from './access.ts'

export const PersonalWay = z.enum(['chatgpt_plan', 'claude_computer', 'gemini_key'])
export type PersonalWay = z.infer<typeof PersonalWay>
export const AiWay = z.enum([...PersonalWay.options, 'own_key', 'local', 'connect', 'wallet'])
export type AiWay = z.infer<typeof AiWay>
export function personal(way?: AiWay): way is PersonalWay {
  return PersonalWay.safeParse(way).success
}
export const AiPayer = z.strictObject({
  way: AiWay,
  provider: z.string(),
  ready: z.boolean(),
  reason: z.string().nullable(),
})
export type AiPayer = z.infer<typeof AiPayer>

export const GoogleInvoice = z.strictObject({
  model: z.string(),
  currency: z.literal('USD'),
  quantity: z.int().positive(),
  unitMaximum: z.string(),
  maximum: z.string(),
  fees: z.literal(0),
  reuse: z.literal(0),
})
export const textPayer = {
  way: AiWay.optional(),
  planStamp: z.hex().length(64).optional(),
}
export const payWith = z.literal('wallet').optional()
export const GeminiLink = z.strictObject({
  key: z.string().regex(/^[A-Za-z0-9_-]{16,512}$/),
  model: z
    .string()
    .regex(/^gemini-[A-Za-z0-9._-]{1,90}$/)
    .optional(),
})
export const AiSelection = z.strictObject({ way: PersonalWay.nullable() })
export const AiChanged = z.strictObject({ ok: z.literal(true) })
export const PersonalAi = z.strictObject({
  preferred: PersonalWay.nullable(),
  models: z.array(z.string()),
  ways: z
    .array(
      z.strictObject({
        way: PersonalWay,
        connected: z.boolean(),
        model: z.string().nullable(),
        state: z.enum(['ready', 'disconnected', 'unavailable']),
        reason: z.string().nullable(),
        next: z.enum(['connect', 'select', 'use', 'start', 'wait', 'reconnect', 'check', 'none']),
      }),
    )
    .length(3),
  wallet: z.boolean(),
  chat: AiPayer,
  text: AiPayer,
})
export type PersonalAi = z.infer<typeof PersonalAi>
export const AiExtract = z.strictObject({
  preferred: PersonalWay.nullable(),
  connected: z.array(PersonalWay),
  models: z.array(z.strictObject({ way: PersonalWay, model: z.string() })),
  texts: z.array(
    z.strictObject({
      way: PersonalWay,
      workspaceId: WorkspaceId,
      createdAt: z.int().positive(),
      result: z.enum(['ready', 'little', 'failed']).nullable(),
      reason: z.string().nullable(),
    }),
  ),
})
