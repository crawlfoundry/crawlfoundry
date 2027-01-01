import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Field, Share } from '@crawlfoundry/ui'
import { spentOf, type BudgetItem } from './budget-data.ts'
import { useSessionPage } from './context.ts'
import type { Locale, Translate } from './messages.ts'
import { orgApi } from './organization-api.ts'
import { euro } from './order-money-data.ts'
import './budget.css'

// Everybody who administers, pays or manages clients reads the budgets. The server decides again.
export const readsBudgets = (o: Organization) =>
  o.role !== 'member' || o.billing || (o.level === 'manage' && o.scope !== 'none')

// Prices without a limit of their own replace a rest this person may not see by a figure that only
// says whether it is enough. It never stands on screen as an amount.
export const seesRest = (o: Organization | undefined) => !!o && (o.role !== 'member' || o.billing)

export function useBudgets(o: Organization | undefined, enabled = true) {
  const { data, generation } = useSessionPage()
  return useQuery({
    queryKey: ['budgets', generation, o?.organizationId, o?.accessRevision, o?.revision],
    enabled: enabled && !!o,
    queryFn: ({ signal }) => orgApi(data.identity.session, o!).budgets(signal),
    // A change renews the key. The figures stay until the new ones arrive.
    placeholderData: (before) => (before?.organizationId === o?.organizationId ? before : undefined),
    refetchInterval: 15000,
    retry: false,
    gcTime: 0,
  })
}

export const Hint = ({ tip, children }: { tip: string; children: ReactNode }) => (
  <abbr title={tip}>{children}</abbr>
)

export function AmountField({
  label,
  hideLabel = true,
  text,
  change,
  placeholder,
  bad = false,
  disabled = false,
}: {
  label: string
  hideLabel?: boolean
  text: string
  change: (text: string) => void
  placeholder?: string | undefined
  bad?: boolean
  disabled?: boolean
}) {
  return (
    <span className="bu-amount">
      <Field
        type="text"
        inputMode="decimal"
        optional
        maxLength={12}
        label={label}
        hiddenLabel={hideLabel}
        value={text}
        change={change}
        invalid={bad}
        disabled={disabled}
        {...(placeholder && { placeholder })}
      />
    </span>
  )
}

// Too narrow for the fields of an open line to stand in its columns.
export function useNarrow(width: number) {
  const host = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    if (!host.current) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setNarrow(entry.contentRect.width < width)
    })
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [width])
  return { host, narrow }
}

export function BudgetMeter({
  item,
  level,
  t,
  locale,
}: {
  item: BudgetItem
  level: string | undefined
  t: Translate
  locale: Locale
}) {
  const used = spentOf(item)
  const held = item.reservedCents
  if (item.maximumCents === null || used === null || held === null) return null
  const share = (cents: number) => Math.min(100, (100 * cents) / Math.max(1, item.maximumCents!))
  const taken = share(used)
  return (
    <span
      className="fd-meter"
      data-level={level}
      role="img"
      aria-label={t('buMeter', {
        used: euro(used, locale),
        held: euro(held, locale),
        maximum: euro(item.maximumCents, locale),
      })}
    >
      <Share value={taken} />
      <Share value={Math.min(100 - taken, share(held))} />
    </span>
  )
}
