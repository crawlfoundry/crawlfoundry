import type { PaymentAccountResult, PaymentFailure, PaymentMode } from '@crawlfoundry/contracts/payments'
import type { GuideAnswer } from './guide-fields.tsx'
import { goTo, say, type Slots } from './guide-say.tsx'
import type { Label, Translate } from './messages.ts'
import { answers } from './payment-board.ts'
import { paymentLinks } from './provider-links.ts'
import { sourceNames } from './top-up.tsx'

// The right a reason is about, as the provider writes it.
export const missingRight = (reason: string | null | undefined) =>
  /^missing_(.+)_(read|write)$/
    .exec(reason ?? '')
    ?.slice(1)
    .join(':')

const texts: Partial<
  Record<PaymentFailure, readonly [what: Label, fix: Label, again: 'check' | 'paste']>
> = {
  invalid_key: ['gdKeyUnknown', 'gdKeyCopyWhole', 'paste'],
  test_key_in_live: ['gdKeyIsTest', 'gdKeyNewLive', 'paste'],
  live_key_in_test: ['gdKeyIsLive', 'gdKeyNewTest', 'paste'],
  wrong_organization: ['gdKeyOther', 'gdKeyOtherFix', 'paste'],
  charges_disabled: ['gdChargesOff', 'gdChargesOffFix', 'check'],
  checkout_refused: ['gdSaleRefused', 'gdSaleRefusedFix', 'check'],
  product_subscription: ['gdProductWrong', 'gdProductAgain', 'check'],
  product_not_found: ['gdProductGone', 'gdProductAgain', 'check'],
  product_archived: ['gdProductGone', 'gdProductAgain', 'check'],
  product_required: ['gdProductGone', 'gdProductAgain', 'check'],
  no_products: ['gdProductGone', 'gdProductAgain', 'check'],
  unavailable: ['gdSilent', 'gdSilentFix', 'check'],
  invalid_response: ['gdUnclear', 'gdSilentFix', 'check'],
}

// What the provider or the server did not like, and what helps.
export function paymentTrouble(
  t: Translate,
  provider: keyof typeof sourceNames,
  mode: PaymentMode,
  { result, reason }: { result?: PaymentAccountResult['result']; reason?: string | null | undefined },
): GuideAnswer {
  const pages = paymentLinks[provider][mode]
  const slots: Slots = { key: goTo(pages.key), account: goTo(pages.account) }
  const name = sourceNames[provider]
  const right = missingRight(reason)
  const [what, fix, again] = (right
    ? (['gdRightMissing', 'gdRightFix', 'check'] as const)
    : texts[reason as PaymentFailure]) ?? [
    result && result !== 'ok' ? answers[result] : 'gdUnclear',
    undefined,
    'check',
  ]
  return {
    state: 'bad',
    again,
    reason,
    say: (
      <>
        <strong>{say(t(what, { name, right: right ?? '' }))}</strong>{' '}
        {fix && say(t(fix, { name }), slots)}
      </>
    ),
  }
}
