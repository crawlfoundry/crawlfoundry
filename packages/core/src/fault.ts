import type { SourceFailure } from '@crawlfoundry/contracts/sources'
import type { ErrorCode } from '@crawlfoundry/contracts/access'

export class Fault extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode) {
    super(code)
    this.code = code
  }
}

export class ProviderError extends Error {
  readonly issue: SourceFailure
  constructor(issue: SourceFailure) {
    super(issue)
    this.issue = issue
  }
}
