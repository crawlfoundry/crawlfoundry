import type { ReactNode } from 'react'
import type { input } from 'zod'
import { Icon, type SymbolName } from '@crawlfoundry/ui'
import type { Budget } from '@crawlfoundry/contracts/order-money'
import { useSessionPage } from './context.ts'
import { useExpired } from './evidence.tsx'
import { decimal, euro, shortPrice, thousandPrice, usdCeiling } from './order-money.tsx'

// The items of an order for result lists or rankings.
export const lineLabels = {
  measurement: 'rkMeasurement',
  protection: 'ppProtection',
  recheck: 'ppRecheck',
} as const

export type PurchaseLine = {
  label: string
  // Left out where the label names every item itself.
  quantity?: number | undefined
  // Exact price per unit from the server in the shown currency. Left out when it is unknown.
  unit?: string | undefined
  // The finished amount of the line, formatted. Never multiplied in the browser.
  amount: string
  // A part that may not be needed: "up to 43 × …", "up to 0.15 €".
  upTo?: boolean | undefined
  // What the line is for, when its name does not say it.
  note?: string | undefined
}
export type PurchasePreviewProps = {
  icon: SymbolName
  title: string
  detail: string
  // The amount the person agrees to, formatted, and what it means ("at most").
  total: string
  totalLabel: string
  currency: 'EUR' | 'USD'
  // Every item of the purchase, a fee too. With a balance the lines are in EUR and
  // add up to the total. With the own provider access they are in USD and add up to
  // supplier.maximumUsd, while the total shows the reservation in EUR.
  lines: PurchaseLine[]
  reused?: { label: string } | { label: string }[] | undefined
  payer: string
  // Cents left in the balance or, with the own provider access, in the daily limit.
  available?: number | null | undefined
  // The cents left are those of the money limits, without a maximum in dollars.
  daily?: boolean | undefined
  // Only with the own provider access, not with a balance at Crawl Foundry.
  supplier?: { maximumUsd: string; budget?: input<typeof Budget> | undefined } | undefined
  // Null: the server names no end, so none is shown.
  expiresAt: number | null
  // The purchase is blocked, for example by a balance that is too low.
  blocked?: boolean | undefined
  note?: string | undefined
  // Inputs of the dialog, directly below the items.
  children?: ReactNode
}

// What a purchase costs, who pays it and how long the price holds. Quote,
// checks and buttons stay in the dialog, the binding amounts on the server.
export function PurchasePreview(props: PurchasePreviewProps) {
  const { t, locale } = useSessionPage()
  const { lines, supplier, available, expiresAt, currency } = props
  const reused = [props.reused ?? []].flat()
  const expired = useExpired(expiresAt ?? 0)
  const label = ({ label, quantity: count, unit, upTo }: PurchaseLine) => {
    if (count === undefined) return label
    if (unit === undefined) return t(upTo ? 'ppLineCountUpTo' : 'ppLineCount', { label, count })
    const price = thousandPrice(unit, locale, currency)
    if (price) return t(upTo ? 'ppLineThousandUpTo' : 'ppLineThousand', { label, count, price })
    return t(upTo ? 'ppLineUpTo' : 'ppLine', { label, count, price: shortPrice(unit, locale, currency) })
  }
  // A price of a few minutes needs the time only, a longer one its day as well.
  const today = new Date(expiresAt ?? 0).toDateString() === new Date().toDateString()
  const time = new Intl.DateTimeFormat(locale, {
    ...(today ? {} : { dateStyle: 'medium' }),
    timeStyle: 'short',
  }).format(expiresAt ?? 0)
  return (
    <>
      <div className="kd-order">
        <span className={'tile ' + (props.blocked ? 'amber' : 'teal')}>
          <Icon name={props.icon} />
        </span>
        <div>
          <strong>{props.title}</strong>
          <span className="sub">{props.detail}</span>
        </div>
        <span className="rk-k4-price">
          <b className="kd-price">{props.total}</b>
          <small className="sub">{props.totalLabel}</small>
        </span>
      </div>
      {(lines.length > 0 || reused.length > 0) && (
        <dl className="rk-add-facts">
          {lines.map((line, index) => (
            <div key={index}>
              <dt>
                {label(line)}
                {line.note && <span className="sub">{line.note}</span>}
              </dt>
              <dd className="rk-num">{line.upTo ? t('ppUpTo', { price: line.amount }) : line.amount}</dd>
            </div>
          ))}
          {reused.map(({ label }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className="rk-num">{t('ppFree')}</dd>
            </div>
          ))}
        </dl>
      )}
      {props.children}
      <dl className="rk-add-facts">
        <div>
          <dt>{t('ppPayer')}</dt>
          <dd>{props.payer}</dd>
        </div>
        {supplier && (
          <div>
            <dt>{t('ppProviderMaximum')}</dt>
            <dd className="rk-num">{usdCeiling(supplier.maximumUsd, locale)}</dd>
          </div>
        )}
        {supplier?.budget && (
          <>
            <div>
              <dt>{t('mlRate')}</dt>
              <dd className="rk-num">1 USD = {decimal(supplier.budget.eurPerUsd, locale)} EUR</dd>
            </div>
            <div>
              <dt>{t('mlReserve')}</dt>
              <dd className="rk-num">{euro(supplier.budget.maximumCents, locale)}</dd>
            </div>
          </>
        )}
        {available !== null && available !== undefined && (
          <div>
            <dt>{t(supplier || props.daily ? 'koDailyRemaining' : 'koAvailable')}</dt>
            <dd className="rk-num">{euro(available, locale)}</dd>
          </div>
        )}
        {expiresAt !== null && (
          <div>
            <dt>{t('ppValid')}</dt>
            <dd className="rk-num">
              <time dateTime={new Date(expiresAt).toISOString()}>
                {expired ? t('ppExpired') : t('ppTime', { time })}
              </time>
            </dd>
          </div>
        )}
      </dl>
      {props.note && <span className="sub">{props.note}</span>}
    </>
  )
}
