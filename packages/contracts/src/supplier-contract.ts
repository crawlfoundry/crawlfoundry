import { z } from 'zod'

// Private operator protocol. Contract text, login and file paths stay local.
const id = z.uuid().toLowerCase()
const hash = z.string().regex(/^[0-9a-f]{64}$/)
export const SupplierScope = z.strictObject({
  epoch: id,
  mode: z.enum(['selfhost', 'cloud', 'connect-local', 'connect-cloud']),
  organizationId: id,
  workspaceId: id.nullable(),
  supplier: z.literal('dataforseo'),
  accountHash: hash,
  product: z.string().regex(/^[A-Za-z][A-Za-z0-9._-]{1,63}$/),
  channel: z.enum(['app', 'api', 'mcp', 'report', 'export', 'reuse', 'wallet', 'connect']),
  recipient: id,
  reference: id,
  expiresAt: z.int().positive(),
})
export const SupplierApproval = z.strictObject({
  action: z.literal('approve-supplier'),
  confirmed: z.literal(true),
  scope: SupplierScope,
  evidenceHash: hash,
})
export const SupplierRevocation = z.strictObject({
  action: z.literal('revoke-supplier'),
  confirmed: z.literal(true),
  id,
})
