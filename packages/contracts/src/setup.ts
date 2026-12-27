import { z } from 'zod'

export const SetupStep = z.strictObject({
  id: z.string(),
  state: z.enum(['open', 'failed', 'done', 'skipped']),
  reason: z.string().nullable(),
  checkedAt: z.int().positive().nullable(),
  copy: z.array(z.strictObject({ id: z.string(), value: z.string() })),
})
export type SetupStep = z.infer<typeof SetupStep>

export const Setup = z.strictObject({
  provider: z.string(),
  steps: z.array(SetupStep),
})
export type Setup = z.infer<typeof Setup>
