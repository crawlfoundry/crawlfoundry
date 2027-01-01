import './program-page.css'
import { useState } from 'react'
import type {
  Budget,
  ConnectionBudget,
  ConnectionPurchase,
  PurchasePayer,
} from '@crawlfoundry/contracts/agent/budgets'
import { budgetPeriodDays } from '@crawlfoundry/contracts/agent/purchases'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, Meter, Notice, ToolButton, HeadNote } from '@crawlfoundry/ui'
import { limitText } from './connect-parts.tsx'
import { useSessionPage } from './context.ts'
import { useProgramCommand } from './program-command.tsx'
import type { Translate } from './messages.ts'
import { euro } from './order-money-data.ts'
import type { Money } from './program-choice.ts'
import { useMoneyApi } from './program-money-api.ts'
import { itemLabel, kindLabel } from './sold-names.ts'

const day = 86400000
export const moneyOf = (budget: Budget): Money => ({
  perPurchaseCents: budget.perPurchaseCents,
  perPeriodCents: budget.perPeriodCents,
  totalCents: budget.totalCents,
  days: Math.max(1, Math.round((budget.endsAt - budget.confirmedAt) / day)),
})
// An ended budget no longer counts for anything.
export const liveBudget = ({ budget }: ConnectionBudget) =>
  budget && budget.state !== 'ended' ? budget : null
export const spent = ({ chargedCents, reservedCents }: Budget['total']) => chargedCents + reservedCents

export function payerText(
  t: Translate,
  { payer, payerName }: Pick<PurchasePayer, 'payer' | 'payerName'>,
) {
  if (payer === 'supplier') return t('vaSumInvoice')
  return payer === 'connect' ? t('vaPayConnect') : t('vaSumBalance', { name: payerName })
}

export function Bar({ used, most, off = false }: { used: number; most: number; off?: boolean }) {
  const share = most > 0 ? (100 * used) / most : 0
  return <Meter value={share} className={'va-bar' + (off ? ' off' : share >= 80 ? ' high' : '')} />
}

// One bar per day of the last thirty, the newest on the right.
function DailyChart({ daily }: Pick<ConnectionBudget, 'daily'>) {
  const { t, locale } = useSessionPage()
  const [today] = useState(() => Math.floor(Date.now() / day) * day)
  const cents = new Map(daily.map((entry) => [entry.day, entry.cents]))
  const most = Math.max(...cents.values())
  const days = Array.from({ length: budgetPeriodDays }, (_, i) => {
    const at = today - (budgetPeriodDays - 1 - i) * day
    return { at, cents: cents.get(new Date(at).toISOString().slice(0, 10)) ?? 0 }
  })
  const label = (at: number) =>
    new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(at)
  return (
    <figure className="va-days">
      <svg
        role="img"
        aria-label={t('vaDailyLabel', { count: daily.length, most: euro(most, locale) })}
        viewBox={`0 0 ${budgetPeriodDays} 100`}
        preserveAspectRatio="none"
      >
        {days.map(({ at, cents }, i) => {
          const height = (cents / most) * 100
          return (
            <rect key={at} x={i + 0.1} y={100 - height} width={0.8} height={height}>
              <title>{`${label(at)}: ${euro(cents, locale)}`}</title>
            </rect>
          )
        })}
      </svg>
      <figcaption>
        <span>{label(days[0]!.at)}</span>
        <span>{t('vaToday')}</span>
      </figcaption>
    </figure>
  )
}

export function BudgetPanel({
  value,
  name,
  mayBuy,
  change,
}: {
  value: ConnectionBudget
  name: string
  // Without the right to buy the program cannot even ask.
  mayBuy: boolean
  change: () => void
}) {
  const { t, locale } = useSessionPage()
  const budget = liveBudget(value)
  const date = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
  if (!budget)
    return (
      <div className="va-purse">
        <p>{t(mayBuy ? 'vaBuysAsk' : 'vaBuysNothing', { program: name })}</p>
        {value.budget && (
          <p className="sub">
            {value.budget.endsAt <= Date.now()
              ? t('vaBudgetEnded', { date: date(value.budget.endsAt) })
              : t('vaBudgetOver')}
          </p>
        )}
        <div>
          <Button icon="plus" onClick={change}>
            {t('vaBudgetSet')}
          </Button>
        </div>
      </div>
    )
  const used = spent(budget.period)
  return (
    <div className="va-purse">
      <p>
        <strong>{euro(used, locale)}</strong>
        <span className="sub">
          {t('vaUsedOf', { amount: limitText(budget.perPeriodCents, locale) })}
        </span>
      </p>
      <Bar used={used} most={budget.perPeriodCents} off={budget.state !== 'active'} />
      {budget.state === 'paused' && (
        <p className="state-text amber">{t('vaPausedText', { program: name })}</p>
      )}
      {budget.state === 'resting' && (
        <Notice
          icon="warning"
          tone="amber"
          title={t('vaResting')}
          description={t('vaRestingText', { payer: payerText(t, value) })}
          action={<Button onClick={change}>{t('vaConfirmAgain')}</Button>}
        />
      )}
      <p className="sub">
        {t('vaBudgetFacts', {
          each: limitText(budget.perPurchaseCents, locale),
          used: euro(spent(budget.total), locale),
          total: limitText(budget.totalCents, locale),
          date: date(budget.endsAt),
        })}{' '}
        {payerText(t, budget.state === 'resting' ? value : { ...value, payer: budget.payer })}.
      </p>
      {value.daily.some(({ cents }) => cents > 0) && <DailyChart daily={value.daily} />}
      <div>
        <Button icon="edit" onClick={change}>
          {t('vaBudgetChange')}
        </Button>
      </div>
    </div>
  )
}

// Stops purchases at once. What the program already ordered still arrives.
export function PauseButton({
  organization,
  connection,
  budget,
}: {
  organization: Organization
  connection: string
  budget: Budget
}) {
  const { t } = useSessionPage()
  const { api } = useMoneyApi(organization)
  const command = useProgramCommand('program-pause')
  const paused = budget.state === 'paused'
  return (
    <>
      <ToolButton
        icon={paused ? 'play' : 'pause'}
        label={t(paused ? 'vaResume' : 'vaPause')}
        busy={command.pending}
        onClick={() => {
          command.run(() =>
            api.state(connection, { budgetId: budget.id, action: paused ? 'resume' : 'pause' }),
          )
        }}
      />
      <HeadNote>{command.problem}</HeadNote>
    </>
  )
}

// New areas bring items of their own. Their page says which area it is.
export const itemText = (t: Translate, item: string) => t(itemLabel(item) ?? 'vaItemOther')
export const kindText = (t: Translate, kind: string) => t(kindLabel(kind) ?? 'vaItemOther')

const states = {
  accepted: 'vaBuy_accepted',
  waiting_approval: 'vaBuy_waiting',
  declined: 'vaBuy_declined',
  withdrawn: 'vaBuy_withdrawn',
  expired: 'vaBuy_expired',
} as const satisfies Record<ConnectionPurchase['state'], string>
const shown = 5
export function PurchaseList({
  items,
  name,
  openApproval,
}: {
  items: ConnectionPurchase[]
  name: string
  openApproval: (purchase: ConnectionPurchase) => void
}) {
  const { t, locale } = useSessionPage()
  const [all, setAll] = useState(false)
  if (!items.length) return <p className="sub">{t('vaBuysNone', { program: name })}</p>
  const date = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit' })
  const most = (p: ConnectionPurchase) => t('ppUpTo', { price: euro(p.maximumCents, locale) })
  // Null: nothing was charged, or nobody knows the amount yet.
  const paid = ({ state, chargedCents }: ConnectionPurchase) =>
    state === 'accepted' && chargedCents !== null ? euro(chargedCents, locale) : null
  // Where it was for, what became of it and who allowed it.
  const about = (p: ConnectionPurchase) =>
    [
      p.site.domain,
      t(p.state === 'accepted' && p.chargedCents === null ? 'vaBuy_running' : states[p.state]),
      p.allowedBy &&
        t('vaAllowedBy', {
          who: p.allowedBy === 'budget' ? t('vaByBudget') : (p.person ?? t('vaByPerson')),
        }),
    ]
      .filter(Boolean)
      .join(' · ')
  return (
    <div className="va-buys">
      {(all ? items : items.slice(0, shown)).map((p) => (
        <div key={p.id} className="va-buy">
          <time dateTime={new Date(p.at).toISOString()}>{date.format(p.at)}</time>
          <span className="cell-label">
            <span>{kindText(t, p.kind)}</span>
            <span className="sub">{about(p)}</span>
            {p.approval !== null && (
              <Button variant="link" onClick={() => openApproval(p)}>
                {t(p.state === 'waiting_approval' ? 'vaCheckBuy' : 'vaOpenBuy')}
              </Button>
            )}
          </span>
          <span className="va-buy-sum">
            <strong>{paid(p) ?? most(p)}</strong>
            {paid(p) && <span className="sub">{most(p)}</span>}
          </span>
        </div>
      ))}
      {items.length > shown && (
        <Button onClick={() => setAll(!all)}>{t(all ? 'vaFewer' : 'vaOlderBuys')}</Button>
      )}
    </div>
  )
}
