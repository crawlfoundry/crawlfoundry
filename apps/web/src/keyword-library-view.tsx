import { Badge } from '@crawlfoundry/ui'
import type { KeywordRow, Position, Statistics } from '@crawlfoundry/contracts/keywords'
import { displayDate, usePage } from './context.ts'
import type { Translate } from './messages.ts'
import { nationalAtPlace, originLabel, type Entry } from './keyword-library-data.ts'

export function positionText(position: Position | null, t: Translate) {
  if (!position) return '–'
  return position.organic === null ? t('kwNoHit', { n: position.depth }) : String(position.organic)
}

export function MarketInfo({ row }: { row: KeywordRow }) {
  const { t } = usePage()
  return (
    <div className="sub">
      {row.market} · {row.language.toUpperCase()} ·{' '}
      {t(row.device === 'mobile' ? 'kwMobile' : 'kwDesktop')}
      {row.location ? ' · ' + row.location : ''}
      {nationalAtPlace(row, row.metrics?.source) && ' · ' + t('klNationalFigures')}
    </div>
  )
}

export function intentName(intent: Statistics['intent'] | undefined, t: Translate) {
  if (!intent) return '–'
  const labels = {
    informational: 'klInfo',
    navigational: 'klBrand',
    commercial: 'kwIntentCommercial',
    transactional: 'kwIntentTransactional',
  } as const
  return t(labels[intent])
}
function IntentBadge({ intent }: { intent: Statistics['intent'] | undefined }) {
  const { t } = usePage()
  const tones = {
    informational: 'blue',
    navigational: 'amber',
    commercial: 'purple',
    transactional: 'teal',
  } as const
  return intent ? <Badge tone={tones[intent]}>{intentName(intent, t)}</Badge> : <>–</>
}
export function Intent({ row }: { row: KeywordRow }) {
  return <IntentBadge intent={row.metrics?.value.intent} />
}
export function Status({ row }: { row: Entry }) {
  const { t } = usePage()
  if (row.saved)
    return row.saved.tracked ? <Badge tone="teal">{t('kwTracked')}</Badge> : <Origin row={row.saved} />
  if (!row.status) return null
  switch (row.status) {
    case 'live':
      return <Badge tone="teal">{t('klPublished')}</Badge>
    case 'work':
      return <Badge tone="blue">{t('klInProgress')}</Badge>
    case 'plan':
      return <span className="kl-planned">{t('klPlanned')}</span>
    case 'open':
      return <span className="sub">{t('open')}</span>
  }
}
function Origin({ row }: { row: KeywordRow }) {
  const { t, locale } = usePage()
  return (
    <span className="sub">
      {t(originLabel(row.source))}
      {row.adoptedAt != null && ' · ' + displayDate(row.adoptedAt, locale)}
    </span>
  )
}
export function scoreName(value: number, t: Translate) {
  return t(
    value < 30
      ? 'krEasyScore'
      : value < 50
        ? 'krMediumScore'
        : value < 70
          ? 'krHardScore'
          : 'krVeryHardScore',
  )
}
export function Score({
  value,
  compact = false,
  strength = false,
}: {
  value: number
  compact?: boolean
  strength?: boolean
}) {
  const { t } = usePage()
  const scale = strength ? 100 - value : value
  const tone = scale < 30 ? 'low' : scale < 50 ? 'medium' : scale < 70 ? 'high' : 'very-high'
  const help = strength ? t('klStrengthInfo') : scoreName(value, t) + ' · ' + t('klMeaning')
  return (
    <span className={'kl-score kl-' + tone} title={help}>
      <meter
        min={0}
        max={100}
        value={value}
        aria-label={strength ? t('klStrength') : t('kwDifficulty') + ' · ' + scoreName(value, t)}
      />
      {compact ? null : <span>{value}</span>}
    </span>
  )
}
export function Movement({ value, percent = false }: { value: Entry['delta']; percent?: boolean }) {
  const { t, locale } = usePage()
  if (value === null) return <>–</>
  if (value === 'new') return <Badge>{t('klNew')}</Badge>
  return (
    <Badge tone={value > 0 ? 'teal' : value < 0 ? 'red' : 'neutral'}>
      {value > 0 ? '↗ +' : value < 0 ? '↘ −' : '±'}
      {Math.abs(value).toLocaleString(locale)}
      {percent ? ' %' : ''}
    </Badge>
  )
}
