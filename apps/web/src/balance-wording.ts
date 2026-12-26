// The same places speak of the own provider account otherwise. Receipts may be
// older than the connection, so their words fit both. A file of its own: the shell
// needs these names and must not load the words of both languages with them.
export const balanceWording = {
  koOwn: 'cnAccount',
  koConfirmExternal: 'cnBuyFrom',
  koOwnBilling: 'cnBilled',
  dvBuyDirect: 'cnPaidBalance',
  dvBuyTerms: 'cnEach',
  dvNoPlatformCharge: 'cnBilled',
  dvReasonBalance: 'cnTooLow',
  mlUsdBilling: 'cnPaidBalance',
  mlDirectBilling: 'cnPaidBalance',
  mlNativeConsent: 'cnTransfer',
  mlConsent: 'cnTransfer',
  mlRate: 'cnRate',
  kdOperatorCost: 'kdFromBalance',
  rkOperatorCost: 'cnCost',
  rkOperatorPerMeasurement: 'cnPerMeasurement',
  odBudgetNote: 'cnBudgetNote',
} as const
