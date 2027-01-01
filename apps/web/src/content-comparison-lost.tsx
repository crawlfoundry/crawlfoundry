import { useState } from 'react'
import type {
  ComparisonPart,
  ComparisonReason,
  ComparisonView,
} from '@crawlfoundry/contracts/content-comparison'
import { AiProviderKind, type ProviderKind } from '@crawlfoundry/contracts/provider-settings'
import { Button } from '@crawlfoundry/ui'
import { useComparisonRoute } from './content-comparison-api.ts'
import {
  ComparisonBuy,
  nameOf,
  Obstacle,
  useComparisonOrder,
  usePriceTip,
} from './content-comparison-buy.tsx'
import { usePage } from './context.ts'
import { ProviderSetUp } from './instance-providers.tsx'
import type { Translate } from './messages.ts'

// What did not arrive. The reason stands with the next step and the way to it.
const account = ['provider_balance', 'provider_access', 'provider_limit', 'model_price'] as const
const passing = ['provider_busy', 'model_unavailable'] as const
const general = ['timeout', 'limit', 'balance', 'operator', 'model_unusable'] as const
const ended = ['no_results', 'too_few_pages', 'supplier', 'stopped'] as const
const among = <T extends ComparisonReason>(all: readonly T[], reason: ComparisonReason | null) =>
  all.find((one) => one === reason)

const lostName = (t: Translate, { kind, provider }: ComparisonPart) =>
  kind === 'serp' ? t('cvLostGoogle') : provider ? nameOf(t, provider) : t('cvLostText')
const askAgain = (t: Translate, { kind, provider }: ComparisonPart) =>
  kind === 'serp'
    ? t('cvAskGoogle')
    : provider
      ? t('cvAskOne', { name: nameOf(t, provider) })
      : t('cvAskText')
// The account that was asked. The AI text runs through the same access as every other AI text.
const accountOf = ({ kind, provider }: ComparisonPart): ProviderKind | undefined =>
  kind === 'serp'
    ? 'dataforseo'
    : kind === 'text'
      ? 'openrouter'
      : AiProviderKind.safeParse(provider).data

// The same reasons for a comparison that ended without any result.
export function useEndText() {
  const { t, data } = usePage()
  const runs = data.directory?.operator === true
  return (reason: ComparisonReason) => {
    const held = among(account, reason)
    if (held) return [t(`cvWhy_${held}`), t(`${runs ? 'cvDo' : 'cvAsk'}_${held}`)].join(' ')
    const soon = among(passing, reason)
    if (soon) return [t(`cvWhy_${soon}`), t('cvWhyLater')].join(' ')
    const plain = among(general, reason) ?? among(ended, reason)
    return t(`cvReason_${plain ?? 'supplier'}`)
  }
}

export function useLostText() {
  const { t, data } = usePage()
  const runs = data.directory?.operator === true
  return (part: ComparisonPart) => {
    const { kind, provider, state } = part
    const name = kind === 'serp' ? 'Google' : provider ? nameOf(t, provider) : t('cvAiOne')
    if (state !== 'failed') return t('cvWaitingText', { name })
    const held = among(account, part.reason)
    // The supplier refused before it did anything, so the server reports that this was free.
    if (held)
      return [t(`cvWhy_${held}`), t('cvLostFree'), t(`${runs ? 'cvDo' : 'cvAsk'}_${held}`)].join(' ')
    const soon = among(passing, part.reason)
    if (soon) return [t(`cvWhy_${soon}`), t('cvLostFree'), t('cvWhyLater')].join(' ')
    const known = among(general, part.reason)
    if (known) return t(`cvReason_${known}`)
    return kind === 'serp' ? t('cvReason_supplier') : t('cvNoAnswerText', { name })
  }
}

// Asks only this one again and, where somebody runs the installation, leads to its account.
export function LostActions({
  view,
  part,
  label,
}: {
  view: ComparisonView
  part: ComparisonPart
  label?: string
}) {
  const { t, site, data } = usePage()
  const [open, show] = useState(false)
  const kind = accountOf(part)
  const runs = data.directory?.operator === true && !!among(account, part.reason)
  if (part.state !== 'failed' || (!site.canStart && !runs)) return null
  return (
    <div className="cv-once">
      {site.canStart && <Retry view={view} part={part} label={label ?? askAgain(t, part)} />}
      {runs && kind && (
        <Button icon="settings" className="cv-buy" onClick={() => show(true)}>
          {t('cvCheckProvider')}
        </Button>
      )}
      {open && kind && <ProviderSetUp kind={kind} close={() => show(false)} />}
    </div>
  )
}

function Retry({ view, part, label }: { view: ComparisonView; part: ComparisonPart; label: string }) {
  const { t } = usePage()
  const route = useComparisonRoute()
  const tip = usePriceTip()
  const { operationId } = part
  const order = useComparisonOrder({
    input: { action: 'retry', id: view.id, part: operationId },
    place: (consent) => route.retry({ ...consent, id: view.id, part: operationId }),
    done: () => {
      route.refresh().catch(() => undefined)
    },
  })
  return (
    <>
      <ComparisonBuy
        order={order}
        label={label}
        icon="refresh"
        tip={tip(askAgain(t, part), order.offer)}
      />
      <Obstacle order={order} kind={accountOf(part)} />
      {order.error !== undefined && (
        <Button variant="link" onClick={order.again}>
          {t('kvPriceAgain')}
        </Button>
      )}
    </>
  )
}

// One line for everything that is missing.
export function LostList({ view, parts }: { view: ComparisonView; parts: ComparisonPart[] }) {
  const { t } = usePage()
  const text = useLostText()
  return (
    <ul className="cv-lost">
      {parts.map((part) => (
        <li key={part.operationId}>
          <strong>{lostName(t, part)}</strong>
          <p>{[text(part), part.kind === 'text' && t('cvLostWords')].filter(Boolean).join(' ')}</p>
          <LostActions view={view} part={part} />
        </li>
      ))}
    </ul>
  )
}
