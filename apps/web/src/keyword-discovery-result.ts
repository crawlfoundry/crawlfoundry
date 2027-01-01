import type { DiscoveryOrder } from '@crawlfoundry/contracts/keyword-discovery'
import { displayDate, type usePage } from './context.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'

type Page = Pick<ReturnType<typeof usePage>, 't' | 'locale'>
type Kind = DiscoveryOrder['kind']

export const active = (order: Pick<DiscoveryOrder, 'state'>) =>
  order.state === 'queued' || order.state === 'running'

const running: Record<Kind, Label> = {
  metrics: 'kdRunsMetrics',
  related: 'kdRunsRelated',
  competitor: 'kdRunsCompetitor',
  fanout: 'kdRunsFanout',
}
const reasons = {
  unavailable: 'kdReasonUnavailable',
  busy: 'kdReasonBusy',
  limit: 'kdReasonLimit',
  model_price: 'aiModelPriceChanged',
  not_exposed: 'kdReasonNotExposed',
} as const satisfies Record<NonNullable<DiscoveryOrder['issue']>, Label>

// What the server says about one purchase: how far it is or how it ended, why,
// and what it cost. Nothing here is guessed from the click.
export function orderStatus(order: DiscoveryOrder, { t, locale }: Page) {
  if (active(order)) {
    const { done, total } = order.progress ?? { done: 0, total: 0 }
    const maximum = t('kdAtMost', { price: euro(order.maximumCents, locale) })
    return {
      title: t(order.googleQuestions ? 'kfRunsGoogle' : running[order.kind]),
      details: [
        total > 1 ? t('kdRunsSteps', { done, total }) : t('kdRunsWaiting'),
        ...(order.found ? [t('kdRunsFound', { count: order.found })] : []),
        maximum,
      ],
      // Requests leave one after the other, about two seconds each.
      note: total > 20 ? t('kdRunsLong') : undefined,
    }
  }
  const { found, state } = order
  const rows = order.kind !== 'metrics'
  const title =
    state === 'unresolved'
      ? t('kdUnresolvedTitle')
      : state === 'cancelled'
        ? t('kdEndCancelled')
        : state === 'expired'
          ? t('kdEndExpired')
          : state === 'failed'
            ? t('kdEndFailed')
            : found
              ? t(order.googleQuestions ? 'kfEndGoogle' : rows ? 'kdEndRows' : 'kdEndMetrics', {
                  count: found,
                })
              : t(order.googleQuestions ? 'kfEndNoGoogle' : rows ? 'kdEndNoRows' : 'kdEndNoMetrics')
  return { title, details: chargeOf(order, { t, locale }), note: reasonOf(order, { t, locale }) }
}

// Why a purchase brought nothing, only a part, or is still open.
export function reasonOf(order: DiscoveryOrder, { t }: Pick<Page, 't' | 'locale'>) {
  if (order.state === 'unresolved') return t('kdReasonUnresolved')
  if (order.state === 'partial' || order.state === 'failed') {
    if (order.kind === 'fanout' && order.issue === 'limit') return t('kdAiLimit')
    if (order.reason === 'balance') return t('dvReasonBalance')
    if (order.reason === 'refused') return t('dvReasonAccount')
    return t(order.issue ? reasons[order.issue] : 'kdReasonBusy')
  }
  if (order.state === 'completed' && !order.found && order.kind !== 'metrics')
    return t(order.googleQuestions ? 'kfReasonNoGoogle' : 'kdReasonNoRows')
  return undefined
}

// "Nothing charged" needs a settled zero without a reservation.
type Charge = Pick<DiscoveryOrder, 'chargedCents' | 'heldCents' | 'heldUntil'>
export function chargeOf(order: Charge, { t, locale }: Page) {
  const parts: string[] = []
  if (order.chargedCents) parts.push(t('koChargedAmount', { amount: euro(order.chargedCents, locale) }))
  else if (order.chargedCents === 0 && order.heldCents === 0) parts.push(t('koNothingCharged'))
  if (order.heldCents > 0)
    parts.push(
      order.heldUntil
        ? t('kdHeldAmountUntil', {
            price: euro(order.heldCents, locale),
            date: displayDate(order.heldUntil, locale),
          })
        : t('kdHeldAmount', { price: euro(order.heldCents, locale) }),
    )
  return parts
}
