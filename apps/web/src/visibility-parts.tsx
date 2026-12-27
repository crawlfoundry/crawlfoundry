import type { ReactNode } from 'react'
import { Button, Icon, Share, SourcedValue, type ValueTip } from '@crawlfoundry/ui'
import type { MeasuredCell } from '@crawlfoundry/contracts/visibility-measured'
import type { VisibilityGap } from '@crawlfoundry/contracts/visibility-schedule'
import type { AnswerOrigin } from '@crawlfoundry/contracts/visibility-summary'
import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { usePage } from './context.ts'
import type { Label, Locale } from './messages.ts'
import { assistantName } from './overview-ai-data.ts'
import { Delta } from './overview-ai-parts.tsx'
import { nameOf } from './visibility-run-lines.tsx'

export const relatedQuestions = (provider: VisibilityProvider | null) =>
  provider === 'google_ai_overview' || provider === 'google_ai_mode'

export type Speaker = { provider: VisibilityProvider | null; model: string; origin: AnswerOrigin }
// As the server names it (AssistantKey): the same name in two origins is two assistants, and only
// where the provider says nothing about the assistant its model does.
export const speakerKey = ({ provider, model, origin }: Speaker) =>
  origin +
  ':' +
  (provider === null || provider === 'openrouter' || provider === 'local'
    ? model.trim().toLowerCase()
    : provider)

export const speakerName = (speaker: Pick<Speaker, 'provider' | 'model'>) => assistantName(speaker)
// In a table head there is no room for the name of the company.
export const shortName = (speaker: Pick<Speaker, 'provider' | 'model'>) =>
  assistantName(speaker).replace(/^Google (?=AI )/, '')
export { nameOf }

export const gaps: Record<VisibilityGap, Label> = {
  limit: 'vsGapLimit',
  provider_limit: 'vsGapProviderLimit',
  price_changed: 'vsPriceChanged',
  balance: 'vsGapBalance',
  busy: 'vsGapBusy',
  access: 'vsGapAccess',
  request: 'vsGapRequest',
  closed: 'vsGapClosed',
  sale_closed: 'vsGapSaleClosed',
  account_changed: 'vsGapAccountChanged',
  module: 'vsGapModule',
  permission: 'vsGapPermission',
  schedule: 'vsGapSchedule',
  cancelled: 'vsGapCancelled',
  prompt: 'vsGapPrompt',
  invalid: 'vsGapInvalid',
  interrupted: 'vsGapInterrupted',
  revoked: 'vsGapRevoked',
  empty: 'vsGapEmpty',
  unavailable: 'vsGapUnavailable',
}

export const share = (value: number | null, locale: Locale) =>
  value === null ? '–' : (value / 100).toLocaleString(locale, { style: 'percent' })

export type Tone = 'good' | 'warn' | 'bad'
export const toneOf = (percent: number | null, good = 60, fair = 30): Tone | undefined =>
  percent === null ? undefined : percent >= good ? 'good' : percent >= fair ? 'warn' : 'bad'
// Links are rarer than names in every answer.
export const linkTone = (percent: number | null) => toneOf(percent, 40, 20)
const words = { good: 'kvGood', warn: 'kvFair', bad: 'kvWeak' } as const
export const toneWord = (tone: Tone): Label => words[tone]

export function Rated({ tone, children }: { tone: Tone | undefined; children: ReactNode }) {
  return <span className={tone && 'kv-' + tone}>{children}</span>
}

// What an assistant said to one question: the place, a no, or why nothing stands here.
export function CellValue({
  cell,
  name,
  words: long = false,
}: {
  cell: MeasuredCell | undefined
  name: string
  // With whole words, where there is room.
  words?: boolean
}) {
  const { t, locale } = usePage()
  if (!cell) return <span className="sub">–</span>
  const { answer, before, state, reason } = cell
  if (!answer) {
    if (state === 'failed' || state === 'unresolved') {
      const text = t(state === 'unresolved' ? 'kvUnresolved' : gaps[reason ?? 'unavailable'])
      return (
        <SourcedValue tip={{ title: name, rows: [], note: text }} mark={!long}>
          <span className="kv-warn kv-failed">
            <Icon name="warning" />
            <span className={long ? undefined : 'sr'}>{t('kvNoAnswer')}</span>
          </span>
        </SourcedValue>
      )
    }
    return (
      <span className="kv-wait" title={t('kvWaiting')}>
        <Icon name="loading" />
        <span className={long ? undefined : 'sr'}>{t('kvWaiting')}</span>
      </span>
    )
  }
  const { mentioned, rank, cited } = answer
  const moved =
    before === null
      ? 0
      : Number(mentioned) - Number(before.mentioned) ||
        (rank !== null && before.rank !== null ? before.rank - rank : 0) ||
        Number(cited) - Number(before.cited)
  const place = (at: { mentioned: boolean; rank: number | null }) =>
    !at.mentioned
      ? t('kvNotNamed')
      : at.rank === null
        ? t('kvNamedPlain')
        : t('kvPlace', { rank: at.rank })
  const tip: ValueTip = {
    title: name,
    rows: [
      {
        name: t('kvAnswerOf'),
        value: place(answer),
        date: new Date(answer.at).toLocaleDateString(locale),
      },
      ...(before
        ? [
            {
              name: t('kvBefore'),
              value: place(before),
              date: new Date(before.at).toLocaleDateString(locale),
            },
          ]
        : []),
    ],
    note: [
      cited && t('kvLinked'),
      // The older answer stays while the newest request failed or is on its way.
      state === 'failed' && t(gaps[reason ?? 'unavailable']),
      answer.provisional && t('kvProvisional'),
    ]
      .filter(Boolean)
      .join(' '),
  }
  return (
    <SourcedValue tip={{ ...tip, note: tip.note || undefined }}>
      <span className={'kv-value kv-' + (!mentioned ? 'bad' : (rank ?? 1) <= 3 ? 'good' : 'warn')}>
        {long
          ? place(answer)
          : !mentioned
            ? t('kvNo')
            : rank === null
              ? t('kvYes')
              : t('kvRank', { rank })}
        {cited && <Icon name="link" />}
        {moved !== 0 && (
          <i className={moved > 0 ? 'kv-up' : 'kv-down'}>
            <span className="sr">{t(moved > 0 ? 'kvBetter' : 'kvWorse')}</span>
          </i>
        )}
        {state === 'failed' && <Icon name="warning" />}
        {['waiting', 'asking', 'counting'].includes(state) && <Icon name="loading" />}
      </span>
    </SourcedValue>
  )
}

export type MeterRow = {
  id: string
  name: ReactNode
  percent: number | null
  // The exact numbers behind the share.
  tip: ValueTip
  change?: number | null | undefined
  // Whether more is better.
  own?: boolean
  // Brands keep one colour, assistants are rated.
  tone?: Tone | undefined
  look?: string
  shown?: string
  pick?: (() => void) | undefined
  active?: boolean
}
// Names with a bar and their share, all in one column each.
export const ShareBar = ({ percent, look }: { percent: number | null; look: string }) => (
  <span className={'kv-bar ' + look}>
    <Share value={percent ?? 0} />
  </span>
)

export function Meters({ rows, label }: { rows: MeterRow[]; label: string }) {
  const { t, locale } = usePage()
  return (
    <ul className="kv-meters" aria-label={label}>
      {rows.map((row) => {
        const { id, percent, change, tone, look = '', pick } = row
        const content = (
          <>
            <span className="kv-name">{row.name}</span>
            <ShareBar percent={percent} look={[look, tone && 'kv-' + tone].filter(Boolean).join(' ')} />
            <SourcedValue tip={row.tip}>
              <b className={tone && !look ? 'kv-' + tone : undefined}>
                {row.shown ?? share(percent, locale)}
              </b>
            </SourcedValue>
            <Delta value={change ?? null} title={t('kvPoints')} flat={row.own === false} />
          </>
        )
        return (
          <li key={id} className={row.active ? 'active' : undefined}>
            {pick ? (
              <Button variant="row" aria-pressed={!!row.active} onClick={pick}>
                {content}
              </Button>
            ) : (
              <div>{content}</div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
