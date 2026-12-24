import { z } from 'zod'

const installation = z.string().regex(/^cf[a-f0-9]{16}$/)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const time = z.int().positive()
const account = z.string().regex(/^[A-Za-z0-9._-]{1,200}$/)

// Sorted, distinct lower-case SHA-256 values with a final LF per value.
// The explicitly reviewed empty list is the digest of zero bytes.
const erasureReceiptLimit = 16_384
export const erasureFileBytes = erasureReceiptLimit * 65
// A literal record separator cannot occur inside a JSON string.
export const erasureSeparator = '\u001e'
export const ErasureReceipts = z.array(digest).max(erasureReceiptLimit)
export function erasureLines(receipts: string[]) {
  return [...new Set(receipts)]
    .sort()
    .map((entry) => entry + '\n')
    .join('')
}

export function parseErasureLines(text: string) {
  if (text.length > erasureFileBytes || text.length % 65)
    throw new Error('Expected at most 16384 SHA-256 receipts, one per LF-terminated line')
  const receipts: string[] = []
  for (let n = 0; n < text.length; n += 65) {
    const value = text.slice(n, n + 64)
    if (text[n + 64] !== '\n' || !digest.safeParse(value).success || value <= (receipts.at(-1) ?? ''))
      throw new Error('Use sorted distinct lowercase SHA-256 receipts with LF line endings')
    receipts.push(value)
  }
  return receipts
}

// An operator attests the independent records, including a documented absence
// of activity. The restored database cannot establish completeness itself.
export const RecoveryReview = z
  .strictObject({
    id: z.uuid().toLowerCase(),
    source: installation,
    target: installation,
    epoch: z.uuid().toLowerCase(),
    archiveSha256: digest,
    backupAt: time,
    from: time,
    through: time,
    reviewedAt: time,
    operator: account,
    organization: z.uuid().toLowerCase().nullable(),
    owner: account.nullable(),
    sourceRetired: z.literal(true),
    reconciled: z.literal(true),
    rolesAndRevocations: digest,
    callsAndReceipts: digest,
    paymentsAndReservations: digest,
    approvalsAndPublications: digest,
    erasures: digest,
    // Historical authenticated role records predate the separate list.
    // A new manual approval always requires it.
    erasureReceiptsSha256: digest.optional(),
  })
  .refine(
    (r) =>
      r.source !== r.target &&
      r.from < r.backupAt &&
      r.backupAt <= r.through &&
      r.through <= r.reviewedAt &&
      (r.organization === null) === (r.owner === null),
  )
export type RecoveryReview = z.infer<typeof RecoveryReview>
