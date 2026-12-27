import { shortReference, type FailureFamily } from '@crawlfoundry/contracts/errors'

// What a failed first fetch, run or purchase shows inside its frame
// (docs/adr/0013-errors.md). The page passes the stored reason's family and the
// amounts the server reported. "Nothing was charged" and a free retry follow
// only from those amounts, never from an assumption of the interface.
export type FailureInput = {
  family: FailureFamily
  // Charged for the failed attempt in EUR cents. Null when the server cannot tell yet.
  chargedCents: number | null
  // Only for an own supplier account: the exact amount in USD, null when it is unknown.
  // Cents alone would read a cost below one cent as nothing.
  chargedUsd?: string | null
  // Price of the same request again in EUR cents. Null when it cannot be repeated.
  retryCents: number | null
  // The viewer may change the installation's supplier settings.
  operator: boolean
  // Request ID of a refused request or ID of the failed run or order.
  reference?: string
}
export type FailureAction =
  // A retry button. Zero shows "Retry · free", otherwise the price opens the usual confirmation.
  | { kind: 'retry'; priceCents: number }
  // The page offers its own remedy in place, for example approving a budget.
  | { kind: 'fix' }
  // Operators get the supplier settings in a modal.
  | { kind: 'operator' }
  // No button. The note says the operator was informed or that it continues on its own.
  // Without a note the reference and "Report a problem" stay the only way forward.
  | { kind: 'none'; note: 'fvOperatorInformed' | 'fvWait' | null }
export type FailureView = {
  // Show esNothingCharged under the action.
  nothingCharged: boolean
  action: FailureAction
  // Short form for fvReference. The full ID goes into the problem report.
  reference: string | null
}

export function failureView(input: FailureInput): FailureView {
  return {
    nothingCharged:
      input.chargedCents === 0 &&
      (input.chargedUsd === undefined || (input.chargedUsd !== null && !/[1-9]/.test(input.chargedUsd))),
    action: actionFor(input),
    reference: input.reference ? shortReference(input.reference) : null,
  }
}

function actionFor({ family, retryCents, operator }: FailureInput): FailureAction {
  switch (family) {
    case 'operator':
      return operator ? { kind: 'operator' } : { kind: 'none', note: 'fvOperatorInformed' }
    case 'user':
    case 'owner':
    case 'site':
      return { kind: 'fix' }
    case 'transient':
    case 'internal':
      if (retryCents !== null) return { kind: 'retry', priceCents: retryCents }
      return { kind: 'none', note: family === 'transient' ? 'fvWait' : null }
  }
}
