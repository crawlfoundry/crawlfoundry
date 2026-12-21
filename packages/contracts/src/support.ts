import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { ErrorCode } from './errors.ts'
import { MailAddress } from './mail.ts'

// A problem report goes to the operator of the installation by e-mail.
export const supportKinds = ['bug', 'help'] as const
export const SupportKind = z.enum(supportKinds)
export type SupportKind = z.infer<typeof SupportKind>
export const supportMessage = { min: 10, max: 4000 } as const

export const SupportStatus = z.strictObject({
  // False without a mail server or without a recipient (support address or operator).
  available: z.boolean(),
  // Without a mail server the person writes from their own mail program to this
  // address (support address or operator). Only a signed-in person learns it.
  contact: MailAddress.optional(),
})
export type SupportStatus = z.infer<typeof SupportStatus>

// Only the path of a view. Query and fragment may carry filters or secrets.
const PagePath = z
  .string()
  .max(500)
  .regex(/^\/[^\s?#\p{Cc}]*$/u)
// One of the last refusals the browser met, so the operator finds it in the logs:
// code, full request ID, time and view. Never an answer text or an input.
// network, proxy and update happen in the browser and carry no request ID.
export const SupportProblem = z.strictObject({
  code: z.union([ErrorCode, z.enum(['network', 'proxy', 'update'])]),
  reference: z.uuid().optional(),
  at: z.int().nonnegative(),
  page: PagePath,
})
export type SupportProblem = z.infer<typeof SupportProblem>

export const SupportReport = z.strictObject({
  kind: SupportKind,
  message: z.string().trim().min(supportMessage.min).max(supportMessage.max),
  page: PagePath,
  // The server checks access and derives the organization from it.
  workspaceId: WorkspaceId.optional(),
  // Newest first.
  problems: z.array(SupportProblem).max(3).optional(),
})
export type SupportReport = z.infer<typeof SupportReport>

export const SupportResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), issue: z.literal('not_configured') }),
])
export type SupportResult = z.infer<typeof SupportResult>
