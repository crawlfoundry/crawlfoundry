import type { Payer } from '@crawlfoundry/contracts/order-money'
import type { Directory } from '@crawlfoundry/contracts/organization'
import type { Label, Translate } from './messages.ts'

// The shell needs the names without loading the texts of both languages.
const common = {
  koOwnBilling: 'cnBilled',
  dvBuyTerms: 'cnEach',
  dvNoPlatformCharge: 'cnBilled',
  mlNativeConsent: 'cnTransfer',
  mlConsent: 'cnTransfer',
} as const
export const balanceWording = {
  ...common,
  koOwn: 'cnAccount',
  koConfirmExternal: 'cnBuyFrom',
  dvReasonBalance: 'cnTooLow',
  mlUsdBilling: 'cnPaidBalance',
  mlDirectBilling: 'cnPaidBalance',
  kdOperatorCost: 'cnBalanceAt',
} as const
const cloudWording = {
  ...common,
  mlUsdBilling: 'mlCloudBilling',
  mlDirectBilling: 'mlCloudBilling',
} as const
const words: Record<Payer, Partial<Record<Label, Label>>> = {
  connect: balanceWording,
  wallet: cloudWording,
  supplier: {},
}

export type Supply = NonNullable<Directory['linked']> | false
export const paymentLabel = (key: Label, linked: Supply, payer?: Payer) =>
  words[payer ?? (linked === true ? 'connect' : linked === 'cloud' ? 'wallet' : 'supplier')][key] ?? key

export const channelPayer = { cloud: 'wallet', connect: 'connect', selfhost: 'supplier' } as const

export function payerText(
  t: Translate,
  payer: Payer | 'operator' | 'selfhost' | 'cloud',
  name: string,
  simulated = false,
) {
  if (simulated) return t('ppTestBalance', { name })
  if (payer === 'connect') return t('cnBalanceAt')
  if (payer === 'wallet' || payer === 'cloud') return t('ppBalanceOf', { name })
  return t('ppOwnAccess')
}
