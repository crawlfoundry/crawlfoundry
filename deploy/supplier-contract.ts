import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import {
  AgreementTerms,
  CloseSales,
  EndAgreement,
  LimitConnect,
  OpenSales,
  RecordAgreement,
  SupplierScope,
  SupplierApproval,
  SupplierRevocation,
} from '@crawlfoundry/contracts/supplier-contract'

const common = { home: z.string().min(1), confirm: z.literal(true) }
const receipt = z.strictObject({ receipt: z.tuple([z.string().min(1)]) })
const grant = receipt.extend(common)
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

const sales = z.strictObject({ ...common, channel: z.string(), supplier: z.string() })
const amount = z.strictObject({ ...common, euros: z.string().regex(/^[1-9][0-9]{0,6}$/) })
export const agreementActions = [
  'model-account',
  'record-agreement',
  'import-agreement',
  'end-agreement',
  'open-sales',
  'close-sales',
  'limit-connect',
] as const

// Standing agreements and the switches that open sales with them.
export function agreementCommand(
  action: (typeof agreementActions)[number],
  options: unknown,
  epoch: string,
  input?: string,
) {
  const confirmed = true
  switch (action) {
    case 'model-account':
      z.strictObject({ home: common.home }).parse(options)
      return { action } as const
    case 'end-agreement':
      return EndAgreement.parse({ action, confirmed, id: revoke.parse(options).grant })
    case 'limit-connect':
      return LimitConnect.parse({ action, confirmed, cents: Number(amount.parse(options).euros) * 100 })
    case 'open-sales':
    case 'close-sales': {
      const { channel, supplier } = sales.parse(options)
      const schema = action === 'open-sales' ? OpenSales : CloseSales
      return schema.parse({ action, confirmed, channel, supplier })
    }
    case 'import-agreement': {
      const [expected] = reviewed.parse(options).receipt
      const prepared = flatScope(packet, input)
      const { epoch: target, evidenceHash, ...terms } = prepared
      const line = canonical(prepared)
      if (target !== epoch || input?.replace(/\r?\n$/, '') !== line)
        throw new Error('Review the prepared agreement and its destination')
      if (
        createHash('sha256')
          .update(line + '\n')
          .digest('hex') !== expected
      )
        throw new Error('The prepared agreement differs from the reviewed file')
      return RecordAgreement.parse({
        action: 'record-agreement',
        confirmed,
        agreement: { ...dated(terms), epoch },
        evidenceHash,
      })
    }
    case 'record-agreement': {
      const [file] = grant.parse(options).receipt
      return RecordAgreement.parse({
        action,
        confirmed,
        agreement: { ...agreementDates(input), epoch },
        evidenceHash: approvalHash(file),
      })
    }
  }
}

function agreementDates(input?: string) {
  return dated(flatScope(AgreementTerms, input))
}

function dated(terms: z.infer<typeof AgreementTerms>) {
  const startsAt = Date.parse(terms.startsAt)
  // The contract includes its last day.
  const endsAt = terms.endsAt === null ? null : Date.parse(terms.endsAt) + 86400000
  if (endsAt !== null && endsAt <= Date.now()) throw new Error('This agreement has already ended')
  return { ...terms, startsAt, endsAt }
}

// Only a private UUID links this record to the operator's files. No free text crosses the boundary.
const portable = AgreementTerms.safeExtend({
  epoch: z.uuid().toLowerCase(),
  reference: z.uuid().toLowerCase(),
})
const packet = portable.safeExtend({ evidenceHash: RecordAgreement.shape.evidenceHash })
const reviewed = z.strictObject({ ...common, receipt: z.tuple([RecordAgreement.shape.evidenceHash]) })

function canonical(value: z.infer<typeof packet>) {
  const { products, uses } = value
  const { startsAt } = dated(value)
  if (startsAt <= 0 || startsAt > Date.now() || value.evidenceHash === value.accountHash)
    throw new Error('Check the agreement dates and receipt')
  if (new Set(products).size !== products.length || new Set(uses).size !== uses.length)
    throw new Error('List each product and use once')
  return JSON.stringify({ ...value, products: products.toSorted(), uses: uses.toSorted() })
}

export function prepareAgreement(options: unknown, input: string) {
  const [file] = receipt.parse(options).receipt
  const terms = flatScope(portable, input)
  return canonical(packet.parse({ ...terms, evidenceHash: approvalHash(file) }))
}

export function checkAgreement(options: unknown, input: string) {
  const [file] = receipt.parse(options).receipt
  const { channel, supplier, products, uses, startsAt, endsAt } = agreementDates(input)
  approvalHash(file)
  return { recorded: false, channel, supplier, products, uses, startsAt, endsAt }
}

function flatScope<T extends object>(schema: z.ZodType<T>, raw = '') {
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
  return scope
}

export function approvalScope<T extends { epoch: string; expiresAt: number }>(
  schema: z.ZodType<T>,
  epoch: string,
  raw = '',
) {
  const scope = flatScope(schema, raw)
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
