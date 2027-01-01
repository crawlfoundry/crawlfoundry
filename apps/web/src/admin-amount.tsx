import { Button, Field } from '@crawlfoundry/ui'
import { useSessionPage } from './context.ts'
import type { Locale } from './messages.ts'

// Whole euros without cents, everything else with both of them.
export const plainEuro = (cents: number, locale: Locale) =>
  new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'EUR',
    trailingZeroDisplay: 'stripIfInteger',
  }).format(cents / 100)
export const amountText = (cents: number, locale: Locale) =>
  (cents / 100).toLocaleString(locale, {
    useGrouping: false,
    minimumFractionDigits: cents % 100 ? 2 : 0,
  })

// One amount in euros with the usual ones to pick.
export function AmountField({
  label,
  value,
  change,
  cents,
  picks,
}: {
  label: string
  value: string
  change: (value: string) => void
  // What the text stands for, so the matching pick is marked.
  cents: number | null
  picks: readonly number[]
}) {
  const { t, locale } = useSessionPage()
  return (
    <div className="ob-amount">
      <Field
        type="text"
        inputMode="decimal"
        label={label}
        value={value}
        change={change}
        maxLength={10}
        autoComplete="off"
      />
      <div className="ob-picks" role="group" aria-label={t('obSuggestions')}>
        {picks.map((pick) => (
          <Button
            key={pick}
            className={pick === cents ? 'active' : ''}
            aria-pressed={pick === cents}
            onClick={() => change(amountText(pick, locale))}
          >
            {plainEuro(pick, locale)}
          </Button>
        ))}
      </div>
    </div>
  )
}
