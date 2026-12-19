import { z } from 'zod'
import { WorkspaceId } from './access.ts'

// A problem report goes to the operator of the installation by e-mail.
export const supportKinds = ['bug', 'help'] as const
export const SupportKind = z.enum(supportKinds)
export type SupportKind = z.infer<typeof SupportKind>
export const supportMessage = { min: 10, max: 4000 } as const

export const SupportStatus = z.strictObject({
  // False without a mail server or without a recipient (support address or operator).
  available: z.boolean(),
})
export type SupportStatus = z.infer<typeof SupportStatus>

export const SupportReport = z.strictObject({
  kind: SupportKind,
  message: z.string().trim().min(supportMessage.min).max(supportMessage.max),
  // Only the path of the current view. Query and fragment may carry filters or secrets.
  page: z
    .string()
    .max(500)
    .regex(/^\/[^\s?#\p{Cc}]*$/u),
  // The server checks access and derives the organization from it.
  workspaceId: WorkspaceId.optional(),
})
export type SupportReport = z.infer<typeof SupportReport>

export const SupportResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), issue: z.literal('not_configured') }),
])
export type SupportResult = z.infer<typeof SupportResult>
