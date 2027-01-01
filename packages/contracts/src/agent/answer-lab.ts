import { z } from 'zod'
import { modelPriceFamily, reasonEnum } from '../reason-enum.ts'

export const answerLabFamily = {
  ...modelPriceFamily,
  cancelled: 'user',
  expired: 'user',
  no_access: 'user',
  unreachable: 'site',
  no_text: 'site',
  invalid_response: 'site',
  unknown_receipt: 'internal',
  interrupted: 'transient',
  provider_setup: 'operator',
} as const
export const LabReason = reasonEnum(answerLabFamily)
export type LabReason = z.infer<typeof LabReason>

export const LabCard = z.strictObject({
  op: z.enum(['start', 'pick', 'preview', 'stop', 'reconcile', 'task', 'draft', 'remove', 'export']),
  id: z.uuid().optional(),
  revision: z.int().positive().max(2147483647).optional(),
})
export type LabCard = z.infer<typeof LabCard>
