import type { ReactNode } from 'react'
import type { input } from 'zod'
import { SourcedValue, type TipRow } from '@crawlfoundry/ui'
import type { GoogleInvoice } from '@crawlfoundry/contracts/ai-payer'
import type { Budget, BudgetUsage } from '@crawlfoundry/contracts/order-money'
import { usePage, useSessionPage, useWords } from './context.ts'
import type { Locale, Translate } from './messages.ts'
import { decimal, euro, metricUsd, supplierAmount, unitPrice } from './order-money-data.ts'

export * from './order-money-data.ts'

// What the supplier invoices in US dollars for an amount shown in euros.
export type Invoice = {
  // The exact amount, and whether it is the most or what was charged in the end.
  usd?: string | null | undefined
  charged?: boolean | undefined
  // How it comes about: once for the request, and each unit.
  base?: string | undefined
  unit?: string | undefined
  quantity?: number | undefined
  // Euros per dollar, as the operator set it. Unknown for some older orders.
  rate?: string | undefined
}
export function invoiceTip({ usd, charged, ...of }: Invoice, t: Translate, locale: Locale) {
  const rows: TipRow[] = []
  if (of.base && /[1-9]/.test(of.base))
    rows.push({ name: t('ppBaseFee'), value: unitPrice(of.base, locale) })
  if (of.unit)
    rows.push({
      name: t('ppUnitPrice'),
      value:
        (of.quantity === undefined ? '' : of.quantity.toLocaleString(locale) + '\u00a0×\u00a0') +
        unitPrice(of.unit, locale),
    })
  if (usd) rows.push({ name: t(charged ? 'ppCharged' : 'ppMost'), value: unitPrice(usd, locale) })
  if (of.rate) rows.push({ name: t('ppRate'), value: `1 USD = ${decimal(of.rate, locale)} EUR` })
  return { title: t('ppInvoice'), rows }
}

export const invoiceOf = (
  pricing: { baseUsd: string; rowUsd: string; externalUsd: string; eurPerUsd: string },
  quantity: number,
): Invoice => ({
  ...{ usd: pricing.externalUsd, base: pricing.baseUsd, unit: pricing.rowUsd, quantity },
  rate: pricing.eurPerUsd,
})

// An amount in euros that carries the invoice of the supplier in its tip. Without an invoice in
// dollars it is only the amount.
export function Price({ invoice, children }: { invoice?: Invoice | undefined; children: ReactNode }) {
  const { t, locale } = useWords()
  if (!invoice) return children
  return (
    <SourcedValue mark tip={invoiceTip(invoice, t, locale)}>
      {children}
    </SourcedValue>
  )
}

export function SupplierAmount({
  value,
  cents,
  maximum = false,
  rate,
  workspaceId,
  label,
}: {
  value: string
  cents?: number | null | undefined
  maximum?: boolean
  rate?: string | undefined
  workspaceId?: string | null | undefined
  label?: (amount: string) => string
}) {
  const { locale, site, data } = useSessionPage()
  const scope = workspaceId === undefined ? site : data.sites.find((s) => s.workspaceId === workspaceId)
  const known = rate ?? (cents ? undefined : scope?.eurPerUsd)
  const amount = supplierAmount(value, locale, known, maximum, cents)
  return (
    <Price invoice={{ usd: value, charged: !maximum, rate: known }}>
      {label ? label(amount) : amount}
    </Price>
  )
}

// What Google bills for an own key. The text names the most in euros, its tip the exact dollars.
export function GooglePrice({
  invoice,
  children,
}: {
  invoice: input<typeof GoogleInvoice> | undefined
  children: ReactNode
}) {
  const { site } = usePage()
  if (!invoice) return children
  const { unitMaximum, maximum, quantity } = invoice
  return (
    <Price invoice={{ usd: maximum, unit: unitMaximum, quantity, rate: site.eurPerUsd }}>
      {children}
    </Price>
  )
}

// Click prices and traffic estimates are measurements, not invoices.
export function MetricMoney({
  value,
  rate,
}: {
  value: number | null | undefined
  rate?: string | null | undefined
}) {
  const { locale, site, t } = usePage()
  if (value == null) return '–'
  const original = metricUsd(value)
  const known = rate ?? site.eurPerUsd
  const text = supplierAmount(original, locale, known)
  if (!known) return text
  return (
    <SourcedValue
      mark
      tip={{ title: t('mrOriginalPrice'), rows: [], note: unitPrice(original, locale) }}
    >
      {text}
    </SourcedValue>
  )
}

export function ClickPrice({
  price,
}: {
  price: { minor: number; currency: string } | null | undefined
}) {
  const { locale } = usePage()
  if (!price) return '–'
  if (price.currency === 'USD') return <MetricMoney value={price.minor / 100} />
  return new Intl.NumberFormat(locale, { style: 'currency', currency: price.currency }).format(
    price.minor / 100,
  )
}

// What an own supplier account holds and used. The original rate stays in the tip even if the
// operator has since changed the tariff.
export function BudgetAmounts({
  budget,
  usd,
  actualUsd,
  missing,
}: {
  budget: input<typeof Budget | typeof BudgetUsage>
  usd?: string | null | undefined
  actualUsd?: string | null | undefined
  missing?: string
}) {
  const { t, locale } = usePage()
  const receipt = 'usedCents' in budget
  const rate = budget.eurPerUsd
  return (
    <>
      <dt>{t(receipt ? 'odBudgetHeld' : 'mlReserve')}</dt>
      <dd>
        <strong>
          <Price invoice={{ usd, rate }}>
            {usd
              ? supplierAmount(usd, locale, rate, true, budget.maximumCents)
              : euro(budget.maximumCents, locale)}
          </Price>
        </strong>
      </dd>
      {receipt && (
        <>
          <dt>{t('odBudgetUsed')}</dt>
          <dd>
            {budget.usedCents === null ? (
              (missing ?? t('odNoAmount'))
            ) : (
              <Price invoice={{ usd: actualUsd, charged: true, rate }}>
                {actualUsd
                  ? supplierAmount(actualUsd, locale, rate, false, budget.usedCents)
                  : euro(budget.usedCents, locale)}
              </Price>
            )}
          </dd>
        </>
      )}
    </>
  )
}
