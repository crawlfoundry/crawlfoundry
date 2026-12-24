import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { RecoveryReview } from '@crawlfoundry/contracts/recovery'

// Independent records are synthetic. No supplier, payment or email is sent.
export function recoveryReview(
  epoch: string,
  backupAt: number,
  operator: string,
  organization: string | null = null,
  owner: string | null = organization ? operator : null,
): RecoveryReview {
  const hash = () => randomBytes(32).toString('hex')
  const through = Date.now()
  return {
    id: randomUUID(),
    source: 'cf0000000000000001',
    target: 'cf0000000000000002',
    epoch,
    archiveSha256: hash(),
    backupAt,
    from: backupAt - 1,
    through,
    reviewedAt: through,
    operator,
    organization,
    owner,
    sourceRetired: true,
    reconciled: true,
    rolesAndRevocations: hash(),
    callsAndReceipts: hash(),
    paymentsAndReservations: hash(),
    approvalsAndPublications: hash(),
    erasures: hash(),
    erasureReceiptsSha256: createHash('sha256').digest('hex'),
  }
}
