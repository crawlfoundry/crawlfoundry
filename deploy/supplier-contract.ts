import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import {
  SupplierScope,
  SupplierApproval,
  SupplierRevocation,
} from '@crawlfoundry/contracts/supplier-contract'

const common = { home: z.string().min(1), confirm: z.literal(true) }
const grant = z.strictObject({ ...common, receipt: z.tuple([z.string().min(1)]) })
const revoke = z.strictObject({ ...common, grant: z.uuid() })

export function supplierCommand(
  action: 'approve-supplier' | 'revoke-supplier',
  options: unknown,
  epoch: string,
  input?: string,
) {
  if (action === 'revoke-supplier')
    return SupplierRevocation.parse({ action, confirmed: true, id: revoke.parse(options).grant })
  const {
    receipt: [file],
  } = grant.parse(options)
  const scope = approvalScope(SupplierScope, epoch, input)
  return SupplierApproval.parse({ action, confirmed: true, scope, evidenceHash: approvalHash(file) })
}

export function approvalScope<T extends { epoch: string; expiresAt: number }>(
  schema: z.ZodType<T>,
  epoch: string,
  raw = '',
) {
  const scope = schema.parse(
    JSON.parse(raw, (_key: string, value: unknown, ctx?: { source?: string }) => {
      if (typeof value === 'number' && String(value) !== ctx?.source)
        throw new Error('Use plain integer amounts and timestamps')
      return value
    }),
  )
  // Only a flat object is accepted. Do not silently let the last of two
  // recipient, product or account fields override the reviewed scope.
  if (raw.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length !== Object.keys(scope).length + 1)
    throw new Error('Review the approval fields')
  const now = Date.now()
  if (scope.epoch !== epoch || scope.expiresAt <= now || scope.expiresAt > now + 86400000)
    throw new Error('Review the installation and the approval window')
  return scope
}

export function approvalHash(file: string) {
  try {
    const info = lstatSync(file)
    if (!info.isFile() || info.size === 0 || info.size > 16 * 1024 * 1024)
      throw new Error('Supply a local written approval up to 16 MiB')
    const fd = openSync(file, 'r')
    try {
      const stat = fstatSync(fd)
      if (stat.dev !== info.dev || stat.ino !== info.ino || stat.size !== info.size)
        throw new Error('Changed approval file')
      const bytes = readFileSync(fd)
      if (bytes.length !== info.size) throw new Error('Changed approval file')
      return createHash('sha256').update(bytes).digest('hex')
    } finally {
      closeSync(fd)
    }
  } catch {
    throw new Error('Supply an unchanged local written approval up to 16 MiB')
  }
}
