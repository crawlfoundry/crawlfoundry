import type { StartDetails } from '@crawlfoundry/contracts/reasons'
import type { SourceFailure } from '@crawlfoundry/contracts/sources'
import type {
  ConflictReason,
  ErrorCode,
  FieldIssue,
  WatchingIssue,
} from '@crawlfoundry/contracts/errors'

// Refuses a request and rolls its transaction back (docs/adr/0013-errors.md).
// Expected outcomes of runs and purchases are values, not faults.
export type FaultDetails = {
  // Seconds until a request refused with retry "later" may be repeated.
  retryAfter?: number
  // Paths and issue codes of an invalid input, never its values.
  fields?: FieldIssue[]
  callWith?: string
  // Why the state changed, only with conflict and detail_expired. consent_missing only with not_shared.
  reason?: ConflictReason
  start?: StartDetails
  newMaximumCents?: number
  // What fixes the watched keywords, only with forbidden and limit_reached.
  watching?: WatchingIssue
}
export class Fault extends Error {
  readonly code: ErrorCode
  readonly details: FaultDetails
  constructor(code: ErrorCode, details: FaultDetails = {}) {
    super(code)
    this.code = code
    this.details = details
  }
}

// Without a crawler. The database says whether waiting helps (app.site_crawl_refusal).
export const noCrawler = () =>
  new Fault('not_configured', { fields: [{ path: 'crawler', issue: 'not_running' }] })

export class ProviderError extends Error {
  readonly issue: SourceFailure
  constructor(issue: SourceFailure) {
    super(issue)
    this.issue = issue
  }
}

// Proven: nobody carried this purchase out, and nobody can anymore.
export class Unbought extends ProviderError {
  constructor() {
    super('unavailable')
  }
}

// Why a request through Connect has no result yet, read from its numbers there.
// `failed` cost the supplier nothing, `charged` did. `closed` also covers every
// other refusal, `busy` and `unreachable` pass by themselves.
export type PartReason =
  'unknown' | 'pending' | 'lost' | 'failed' | 'charged' | 'closed' | 'busy' | 'unreachable'
export class Unsettled extends ProviderError {
  readonly reason: PartReason
  constructor(reason: PartReason) {
    super('unavailable')
    this.reason = reason
  }
}
