import { z } from 'zod'
import { OrganizationId, Revision, Site, WorkspaceId } from './access.ts'
import { Organization } from './organization.ts'
import { Preferences } from './settings.ts'

export const TransferCode = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const Code = TransferCode
export const transferGroups = ['keywords', 'metrics', 'rankings', 'audits'] as const
export type TransferGroup = (typeof transferGroups)[number]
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
const Handover = Ticket.extend({
  inventory: Inventory,
  workspaceId: WorkspaceId,
  revision: Revision,
  domain: Site.shape.domain,
  source: OrganizationId,
  sourceName: Name,
  target: OrganizationId,
  targetName: Name,
})
export const SiteTransferBlocker = z.enum([
  'changed',
  'domain',
  'capacity',
  'jobs',
  'funds',
  'connections',
  'schedules',
  'invitations',
  'documents',
  'rankings',
  'audits',
])
export type SiteTransferBlocker = z.infer<typeof SiteTransferBlocker>
export const SiteTransfer = Handover.extend({ blockers: z.array(SiteTransferBlocker) })
export type SiteTransfer = z.infer<typeof SiteTransfer>
export const SiteTransfers = z.strictObject({
  ticket: Ticket.nullable(),
  transfers: z.array(SiteTransfer),
})
export type SiteTransfers = z.infer<typeof SiteTransfers>
const Approval = Handover.extend({
  confirmed: z.literal(true),
  approved: z.array(z.enum(transferGroups)).max(transferGroups.length),
})
const Change = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('issue'), replace: Ticket.shape.id.nullable() }),
  z.strictObject({ action: z.literal('preview'), workspaceId: WorkspaceId, code: Code }),
  Approval.extend({ action: z.literal('offer'), code: Code }),
  Approval.extend({ action: z.literal('accept') }),
  z.strictObject({ action: z.literal('cancel'), id: Ticket.shape.id }),
])
export type SiteTransferChange = z.infer<typeof Change>
export const SiteTransferCommand = z.strictObject({ revision: Revision, change: Change })
export type SiteTransferCommand = z.infer<typeof SiteTransferCommand>
export const SiteTransferResult = z.discriminatedUnion('action', [
  Ticket.extend({ action: z.literal('issue'), code: Code }),
  z.strictObject({ action: z.literal('preview'), transfer: SiteTransfer }),
  z.strictObject({ action: z.literal('blocked'), blockers: z.array(SiteTransferBlocker).min(1) }),
  z.strictObject({ action: z.enum(['offer', 'accept', 'cancel']) }),
])
export type SiteTransferResult = z.infer<typeof SiteTransferResult>
