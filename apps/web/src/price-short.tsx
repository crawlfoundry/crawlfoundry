import type { PurchaseLimit } from '@crawlfoundry/contracts/order-money'
import { Notice } from '@crawlfoundry/ui'
import { limitOf } from './budget-data.ts'
import { usePage } from './context.ts'
import { euro } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { TopUpButton } from './top-up.tsx'

// Under a price that cannot be paid right now: the balance is too small or a limit is in the way.
// Once a limit was raised here, the same place says that the price fits.
export function PriceShort({
  offer: { maximumCents, blocked, limit },
  available,
  raised,
  close,
}: {
  offer: {
    maximumCents: number
    blocked: 'limit' | 'balance' | null
    limit?: PurchaseLimit | null | undefined
  }
  // Null: this person does not see what is left.
  available: number | null
  // Reads the price again.
  raised: () => unknown
  close?: () => void
}) {
  const page = usePage()
  const { t, locale, site, data } = page
  const payer = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const wallet = blocked === 'balance'
  return (
    <OwnLimit
      needed={maximumCents}
      available={available}
      fits={!blocked}
      limit={wallet ? undefined : limitOf([{ maximumCents, blocked, limit }])}
      raised={raised}
      {...(close && { close })}
    >
      <Notice
        tone="amber"
        icon="wallet"
        title={
          available === null
            ? t(wallet ? 'koNoBalance' : 'koNoBudget')
            : t(wallet ? 'lvNoBalance' : 'lvNoLimit', { rest: euro(available, locale) })
        }
        description={available === null && t('buHidden')}
        action={
          wallet &&
          payer && (
            <TopUpButton {...page} view={{ organization: payer }} variant="primary" renew={raised} />
          )
        }
      />
    </OwnLimit>
  )
}
