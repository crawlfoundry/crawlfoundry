import { useRef, useState, type ReactNode } from 'react'
import type { input } from 'zod'
import { Icon, Layers, Segments, SourcedValue, type SymbolName } from '@crawlfoundry/ui'
import type { Budget, PurchaseLimit } from '@crawlfoundry/contracts/order-money'
import { Hint } from './budget-parts.tsx'
import { useSessionPage } from './context.ts'
import { useExpired } from './evidence.tsx'
import type { Locale, Translate } from './messages.ts'
import { euro, lineAmounts, Price, shortPrice, thousandPrice } from './order-money.tsx'
import { overflows, useFit } from './paged.tsx'

// The items of an order for result lists or rankings.
export const lineLabels = {
  measurement: 'rkMeasurement',
  protection: 'ppProtection',
  recheck: 'ppRecheck',
} as const

// What a line is and how much of it, with its price per unit in euros where the balance pays.
export function lineText(
  t: Translate,
  locale: Locale,
  { label, quantity: count, unit, upTo }: Pick<PurchaseLine, 'label' | 'quantity' | 'unit' | 'upTo'>,
) {
  if (count === undefined) return label
  if (unit === undefined) return t(upTo ? 'ppLineCountUpTo' : 'ppLineCount', { label, count })
  const price = thousandPrice(unit, locale)
  if (price) return t(upTo ? 'ppLineThousandUpTo' : 'ppLineThousand', { label, count, price })
  return t(upTo ? 'ppLineUpTo' : 'ppLine', { label, count, price: shortPrice(unit, locale) })
}

export type PurchaseLine = {
  label: string
  // Left out where the label names every item itself.
  quantity?: number | undefined
  // Exact price per unit from the server in `currency`. Left out when it is unknown.
  unit?: string | undefined
  // The finished amount of the line, formatted. Never multiplied in the browser. Left out with
  // the exact dollars of the supplier. Then the line shows its share of the total.
  amount?: string | undefined
  usd?: string | undefined
  // The same with exact euros, which can end in parts of a cent.
  eur?: string | undefined
  // A fee in `currency`, once for the whole line.
  base?: string | undefined
  // A part that may not be needed: "up to 43 × …", "up to 0.15 €".
  upTo?: boolean | undefined
  // What the line is for, when its name does not say it.
  note?: string | undefined
  // The same as a tooltip, where every row counts.
  hint?: string | undefined
}
type PurchaseFactsProps = {
  // The currency of the prices per unit. Amounts are always shown in euros. What the own
  // supplier account is charged in dollars stands in the tip of each amount.
  currency: 'EUR' | 'USD'
  // Every item of the purchase, a fee too. The lines add up to the total.
  lines: PurchaseLine[]
  // The total in cents, for lines with exact euros.
  cents?: number | undefined
  reused?: { label: string } | { label: string }[] | undefined
  payer: string
  // Cents left in the balance or, with the own provider access, in the daily limit.
  available?: number | null | undefined
  // The tightest limit. Its rest is null when this person may not see it.
  limit?: Pick<PurchaseLimit, 'remainingCents'> | null | undefined
  // The cents left are those of the money limits, without a maximum in dollars.
  daily?: boolean | undefined
  // Only with the own provider access, not with a balance at Crawl Foundry.
  supplier?: { maximumUsd: string; budget?: input<typeof Budget> | undefined } | undefined
  // Euros per dollar where the lines name prices in dollars without such a maximum.
  rate?: string | undefined
  // Null: the server names no end, so none is shown.
  expiresAt: number | null
  note?: string | undefined
  // What the purchase leaves out.
  left?: ReactNode
  // Inputs of the dialog, directly below the items.
  children?: ReactNode
}
export type PurchasePreviewProps = PurchaseFactsProps & {
  icon: SymbolName
  title: string
  detail: string
  // The amount the person agrees to, formatted, and what it means ("at most").
  total: string
  totalLabel: string
  // The purchase is blocked, for example by a balance that is too low.
  blocked?: boolean | undefined
}

// What a purchase costs, who pays it and how long the price holds. Quote,
// checks and buttons stay in the dialog, the binding amounts on the server.
export function PurchasePreview({
  icon,
  title,
  detail,
  total,
  totalLabel,
  blocked,
  ...facts
}: PurchasePreviewProps) {
  const { site } = useSessionPage()
  return (
    <>
      <div className="kd-order">
        <span className={'tile ' + (blocked ? 'amber' : 'teal')}>
          <Icon name={icon} />
        </span>
        <div>
          <strong>{title}</strong>
          <span className="sub">{detail}</span>
        </div>
        <span className="rk-k4-price">
          <b className="kd-price">
            <Price invoice={suppliedBy(facts.supplier, facts.rate ?? site?.eurPerUsd)}>{total}</Price>
          </b>
          <small className="sub">{totalLabel}</small>
        </span>
      </div>
      <PurchaseFacts {...facts} />
    </>
  )
}

const suppliedBy = (supplier: PurchaseFactsProps['supplier'], rate?: string) =>
  supplier && { usd: supplier.maximumUsd, rate: supplier.budget?.eurPerUsd ?? rate }

// The same without the total, for a page that keeps the total beside its button. Where a window
// has no room for all of it, items and payment take turns on one place.
export function PurchaseFacts(props: PurchaseFactsProps) {
  const { t, locale, site } = useSessionPage()
  const { lines, supplier, available, expiresAt, currency } = props
  const hidden = props.limit?.remainingCents === null
  const box = useRef<HTMLDivElement>(null)
  const [split, divide] = useState(false)
  const [part, show] = useState<'items' | 'payment' | 'left'>('items')
  useFit(
    box,
    () => {
      if (!split && overflows(box.current?.closest('dialog'))) divide(true)
    },
    () => divide(false),
  )
  const reused = [props.reused ?? []].flat()
  const expired = useExpired(expiresAt ?? 0)
  // What the lines cost in dollars, as parts of the total. Without a rate they stay dollars.
  const rate = supplier?.budget?.eurPerUsd ?? props.rate ?? site?.eurPerUsd
  const reserved = props.cents ?? supplier?.budget?.maximumCents
  const exact = lines.filter(({ amount }) => amount === undefined)
  const shares = lineAmounts(exact, reserved, locale, rate)
  const amounts = lines.map((line) => {
    const text = line.amount ?? shares.shift()
    const { usd, unit, base, quantity } = line
    const invoiced = usd !== undefined || (currency === 'USD' && (!!unit || !!base))
    return (
      <Price invoice={invoiced ? { usd, unit, base, quantity, rate } : undefined}>
        {line.upTo ? t('ppUpTo', { price: text ?? '–' }) : text}
      </Price>
    )
  })
  // The prices of an own account are dollars and stand in the tip of the amount.
  const label = (line: PurchaseLine) =>
    lineText(
      t,
      locale,
      currency === 'USD' || line.usd !== undefined ? { ...line, unit: undefined } : line,
    )
  // A price of a few minutes needs the time only, a longer one its day as well.
  const today = new Date(expiresAt ?? 0).toDateString() === new Date().toDateString()
  const time = new Intl.DateTimeFormat(locale, {
    ...(today ? {} : { dateStyle: 'medium' }),
    timeStyle: 'short',
  }).format(expiresAt ?? 0)
  const items = (lines.length > 0 || reused.length > 0) && (
    <dl className="rk-add-facts">
      {lines.map((line, index) => (
        <div key={index}>
          <dt>
            {line.hint ? (
              <SourcedValue
                mark
                className="pp-hint"
                tip={{ title: line.label, rows: [], note: line.hint }}
              >
                {label(line)}
              </SourcedValue>
            ) : (
              label(line)
            )}
            {line.note && <span className="sub">{line.note}</span>}
          </dt>
          <dd className="rk-num">{amounts[index]}</dd>
        </div>
      ))}
      {reused.map(({ label }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="rk-num">{t('ppFree')}</dd>
        </div>
      ))}
    </dl>
  )
  const payment = (
    <dl className="rk-add-facts">
      <div>
        <dt>{t('ppPayer')}</dt>
        <dd>{props.payer}</dd>
      </div>
      {(hidden || (available !== null && available !== undefined)) && (
        <div>
          <dt>{t(supplier || props.daily ? 'koDailyRemaining' : 'koAvailable')}</dt>
          <dd className="rk-num">
            {hidden ? <Hint tip={t('buHidden')}>–</Hint> : euro(available ?? 0, locale)}
          </dd>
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
  )
  const note = props.note && <span className="sub">{props.note}</span>
  // The remark goes where there is more room.
  const rows = lines.reduce((sum, line) => sum + (line.note ? 3 : 1), reused.length)
  const noted = rows > 3 ? 'payment' : 'items'
  const parts = [
    { key: 'items' as const, label: t('ppItems'), node: items },
    { key: 'payment' as const, label: t('ppPayment'), node: payment },
    { key: 'left' as const, label: t('ppLeft'), node: props.left },
  ].slice(0, props.left ? 3 : 2)
  return (
    <div ref={box} className="pp-facts" data-whole={split ? undefined : ''}>
      {split ? (
        <>
          <Segments
            label={t('ppParts')}
            value={part}
            change={show}
            options={parts.map(({ key, label }) => ({ value: key, label }))}
          />
          <Layers
            at={part}
            of={parts.map(({ key, node }) => ({
              key,
              node: (
                <div className="stack compact">
                  {node}
                  {key === noted && note}
                </div>
              ),
            }))}
          />
          {props.children}
        </>
      ) : (
        <>
          {items}
          {props.children}
          {payment}
          {note}
          {props.left}
        </>
      )}
    </div>
  )
}
