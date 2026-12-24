import { hkdfSync } from 'node:crypto'
import { z } from 'zod'
import type { PaymentProviderKind } from '@crawlfoundry/contracts/payments'
import type { payments } from '@crawlfoundry/database'
import { providerHttp, type Transport } from '../providers/provider-http.ts'
import { openSealed, seal } from '../sources.ts'
import { polar } from './polar.ts'
import { stripe } from './stripe.ts'
import type { Account, PaymentProvider } from './provider.ts'

// A separate key for merchant secrets. The mail service also works off payments, so
// its key is the start and no installation needs another secret file. The other
// workers hold neither.
export function paymentKey(mailKey: Buffer) {
  if (mailKey.length !== 32) throw new Error('Invalid payment key')
  return Buffer.from(hkdfSync('sha256', mailKey, '', 'crawl-foundry/payments/v1', 32))
}
type Bound = Pick<Account, 'provider' | 'mode' | 'reference'>
// A sealed secret opens only for its own provider, mode, account and purpose.
const context = (a: Bound, purpose: 'key' | 'hook') =>
  Buffer.from(
    JSON.stringify(['crawl-foundry/payment-secret/v1', a.provider, a.mode, a.reference, purpose]),
  )
const Secret = z.string().min(1).max(4096)
export function sealSecret(key: Buffer, a: Bound, purpose: 'key' | 'hook', secret: string) {
  return seal(key, secret, context(a, purpose))
}
export function openSecret(key: Buffer, a: Bound, purpose: 'key' | 'hook', sealed: string) {
  return Secret.parse(openSealed(key, sealed, context(a, purpose)))
}
export function openAccount(key: Buffer, row: payments.RuntimeAccount): Account {
  const { id, provider, mode, reference, product, seller } = row
  return {
    id,
    provider,
    mode,
    reference,
    product,
    seller,
    secret: openSecret(key, row, 'key', row.sealed),
  }
}

export type PaymentProviders = Partial<Record<PaymentProviderKind, PaymentProvider>>
// Each request resolves and pins the provider's address again.
const direct: Transport = (request) => providerHttp(undefined, 15000)(request)
export function paymentProviders(send: Transport = direct): PaymentProviders {
  return { polar: polar(send), stripe: stripe(send) }
}
