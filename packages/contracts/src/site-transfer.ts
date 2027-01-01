import { z } from 'zod'
import { OrganizationId, Revision, Site, WorkspaceId } from './access.ts'
import { Organization } from './organization.ts'
import { InvitationReceipt, LinkDelivery, MailAddress } from './mail.ts'
import { Preferences } from './settings.ts'

// Sixteen characters in groups of four, 80 random bits. No letter looks like a digit, so
// the code can be read out and typed.
export const handoverLetters = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
export const HandoverCode = z
  .string()
  .regex(new RegExp('^[' + handoverLetters + ']{4}(-[' + handoverLetters + ']{4}){3}$'))
// A typed code without regard to case, spaces, dashes and look-alike characters.
export function readHandoverCode(input: string) {
  const plain = input
    .toUpperCase()
    .replace(/[\s\p{Pd}]/gu, '')
    .replaceAll('O', '0')
    .replace(/[IL]/g, '1')
  const code = HandoverCode.safeParse(plain.match(/.{1,4}/g)?.join('-'))
  return code.success ? code.data : undefined
}
const Inventory = Preferences.pick({ market: true, language: true, pageLimit: true }).extend({
  keywords: z.int().nonnegative(),
  metrics: z.int().nonnegative(),
  rankings: z.int().nonnegative(),
  audits: z.int().nonnegative(),
  pages: z.int().nonnegative(),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
})
const Ticket = z.strictObject({ id: z.uuid().toLowerCase(), expiresAt: z.int().positive() })
const Name = Organization.shape.name
export const HandoverBlocker = z.enum(['changed', 'domain', 'archived', 'capacity', 'jobs'])
export type HandoverBlocker = z.infer<typeof HandoverBlocker>

export const HandoverScope = z.strictObject({
  workspaceId: WorkspaceId,
  domain: Site.shape.domain,
  name: Preferences.shape.name,
  sourceName: Name,
  inventory: Inventory,
  ends: z.tuple([
    z.literal('connections'),
    z.literal('programs'),
    z.literal('budgets'),
    z.literal('schedules'),
  ]),
  // Audits only when some stay. Audits of uploaded pages move.
  stays: z.array(z.enum(['documents', 'tasks', 'purchased', 'audits'])).max(4),
})
// The current owner never learns the chosen client.
const Recipient = z.strictObject({
  name: z.string().min(1).max(200),
  organizationId: OrganizationId,
  organization: Name,
})
// Without a client the website gets one of its own.
const Customer = z.uuid().nullable()
const Invitation = Ticket.extend({ scope: HandoverScope })
const Proof = Invitation.extend({ recipient: Recipient, confirmed: z.literal(true) })
const Entry = Invitation.extend({
  delivery: LinkDelivery.optional(),
  direction: z.enum(['outgoing', 'incoming']),
  // Whether this person may finish it. Another owner of the same organization can withdraw it.
  own: z.boolean(),
  recipient: Recipient.nullable(),
  // Only for the receiving side.
  customerId: Customer,
  blockers: z.array(HandoverBlocker),
})
const InputCode = z.string().max(2048)
export const HandoverCommand = z.strictObject({
  revision: Revision,
  change: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('list') }),
    z.strictObject({ action: z.literal('check'), workspaceId: WorkspaceId }),
    z.strictObject({ action: z.literal('create'), scope: HandoverScope, email: MailAddress.optional() }),
    z.strictObject({ action: z.literal('inspect'), code: InputCode }),
    Invitation.extend({
      action: z.literal('claim'),
      customerId: Customer,
      code: InputCode,
      receipt: InvitationReceipt.optional(),
    }),
    Proof.extend({ action: z.literal('confirm') }),
    z.strictObject({ action: z.literal('withdraw'), id: Ticket.shape.id }),
  ]),
})
export type HandoverCommand = z.infer<typeof HandoverCommand>
export const HandoverResult = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), items: z.array(Entry) }),
  z.strictObject({
    action: z.literal('check'),
    scope: HandoverScope,
    blockers: z.array(HandoverBlocker),
    mailUnavailable: z.literal('mail_unavailable').nullable(),
  }),
  Ticket.extend({
    action: z.literal('create'),
    code: HandoverCode,
    // The same code behind the #. Without a public address of the installation only the path.
    link: z.union([z.url(), z.string().startsWith('/#handover=')]),
    mailed: z.boolean(),
    delivery: LinkDelivery.optional(),
  }),
  // Domain and room at the destination, before anybody claims.
  Invitation.extend({ action: z.literal('inspect'), blockers: z.array(HandoverBlocker) }),
  // mailed: the new owner gets an email as soon as the current one confirms.
  z.strictObject({ action: z.literal('claim'), recipient: Recipient, mailed: z.boolean() }),
  z.strictObject({ action: z.literal('confirm'), workspaceId: WorkspaceId }),
  z.strictObject({ action: z.literal('withdraw') }),
  z.strictObject({ action: z.literal('blocked'), blockers: z.array(HandoverBlocker).min(1) }),
])
export type HandoverResult = z.infer<typeof HandoverResult>
export type HandoverEntry = z.infer<typeof Entry>
export type HandoverScope = z.infer<typeof HandoverScope>
