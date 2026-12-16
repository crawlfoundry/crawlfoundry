import { useState, type ReactNode } from 'react'
import {
  Badge,
  Button,
  Check,
  DataTable,
  Icon,
  Panel,
  Trend,
  type Column,
  type SymbolName,
  type Tone,
} from '@crawlfoundry/ui'
import {
  Criterion,
  type Filter,
  type KeywordRow,
  type Position,
  type Statistics,
} from '@crawlfoundry/contracts/keywords'
import { displayDate, usePage, type Search } from './context.ts'
import type { Translate } from './messages.ts'
import {
  currency,
  estimateClicks,
  originLabel,
  recentDemand,
  type Entry,
  type Summary,
} from './keyword-library-data.ts'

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

export function LibrarySummary({ data, demand }: { data: Summary; demand: number[] }) {
  const { t, locale } = usePage()
  const { summary, total, topTen, withSerp } = data
  function item(
    label: string,
    icon: SymbolName,
    tone: Tone,
    value: number | null | undefined,
    count?: number,
    graphic?: ReactNode,
  ) {
    const coverage = count == null ? undefined : t('klMeasured', { measured: count, total })
    return (
      <div className="kl-stat" title={coverage}>
        <span className={'tile ' + tone}>
          <Icon name={icon} />
        </span>
        <div>
          <span className="sub">{label}</span>
          <strong>{value?.toLocaleString(locale) ?? '–'}</strong>
          {count != null && count > 0 && count < total && <span className="sub">{coverage}</span>}
        </div>
        {graphic}
      </div>
    )
  }
  return (
    <Panel className="kl-summary">
      {item(t('kwTotal'), 'bookmark', 'teal', total)}
      {item(
        t('klMonth'),
        'search',
        'purple',
        summary?.volume,
        summary?.volumeCount,
        demand.length > 1 && <Trend values={demand} label={t('kwTrend') + ' ' + demand.join(', ')} />,
      )}
      {item(
        t('kwTopTen'),
        'trend',
        'blue',
        withSerp ? topTen : null,
        withSerp,
        withSerp > 0 && (
          <svg aria-hidden="true" viewBox="0 0 42 42" className="kl-donut">
            <circle cx="21" cy="21" r="18" stroke="var(--line)" />
            <circle
              cx="21"
              cy="21"
              r="18"
              stroke="currentColor"
              pathLength="100"
              strokeDasharray={(100 * topTen) / withSerp + ' 100'}
              transform="rotate(-90 21 21)"
            />
          </svg>
        ),
      )}
      {item(t('klAverage'), 'target', 'amber', summary?.difficulty, summary?.difficultyCount)}
    </Panel>
  )
}

function Spark({ row, tracking }: { row: Entry; tracking: boolean }) {
  const { t } = usePage()
  const points = tracking ? row.ranks : recentDemand(row.metrics?.trend ?? []).map((p) => p.value)
  if (points.length < 2 || !points.every((p): p is number => p != null)) return <>–</>
  const delta = tracking ? row.delta : row.change
  const label = t(tracking ? (row.saved ? 'klHistory' : 'klWeeks') : 'kwTrend')
  return (
    <span className={typeof delta === 'number' && delta < 0 ? 'kl-loss' : 'kl-gain'}>
      <Trend
        values={points}
        reverse={tracking}
        label={row.saved || !tracking ? label + ' ' + points.join(', ') : label}
      />
    </span>
  )
}
type TableProps = {
  rows: Entry[]
  filter: Filter
  preset: NonNullable<Search['kwPreset']>
  selected: Entry[]
  select: (items: Entry[]) => void
  open: (row: Entry) => void
  sort: (order: Filter['order'], desc: boolean) => void
  empty: ReactNode
}
export function LibraryTable({ rows, filter, preset, selected, select, open, sort, empty }: TableProps) {
  const { t, locale } = usePage()
  const [detail, expand] = useState<string>()
  const tracking = !!filter.tracked
  const selectedIds = new Set(selected.map((r) => r.id))
  const all = rows.length > 0 && rows.every((r) => selectedIds.has(r.id))
  const columns: Column<Entry>[] = [
    {
      id: 'select',
      title: t('kwPageAll'),
      mobile: true,
      header: (
        <Check
          hiddenLabel
          label={t('kwPageAll')}
          checked={all}
          change={(checked) => select(checked ? rows : [])}
        />
      ),
      display: (r) => (
        <Check
          hiddenLabel
          checked={selectedIds.has(r.id)}
          label={t('kwPick', {
            item: r.phrase + (r.saved ? ' ' + r.saved.market + ' ' + r.saved.device : ''),
          })}
          change={(checked) =>
            select(checked ? [...selected, r] : selected.filter((s) => s.id !== r.id))
          }
        />
      ),
    },
    {
      id: 'phrase',
      title: t('keyword'),
      sort: (r) => r.phrase,
      mobile: true,
      display: (r) => (
        <div className="kl-name">
          <Button variant="link" onClick={() => open(r)}>
            {r.phrase}
          </Button>
          {!tracking && r.lists.length > 0 && <div className="sub">{r.lists.join(' · ')}</div>}
          {r.saved && <MarketInfo row={r.saved} />}
          {tracking && r.saved?.position && (
            <div className="sub">
              {t('checkedAt')} · {displayDate(r.saved.position.observedAt, locale)}
            </div>
          )}
        </div>
      ),
    },
  ]
  const volume: Column<Entry> = {
    id: 'volume',
    title: t('klVolume'),
    numeric: true,
    mobile: !tracking,
    sort: (r) => r.metrics?.volume ?? -1,
    display: (r) => r.metrics?.volume?.toLocaleString(locale) ?? '–',
  }
  const position: Column<Entry> = {
    id: 'position',
    title: t('kwPosition'),
    numeric: true,
    mobile: true,
    sort: (r) => r.position ?? -1,
    display: (r) => (
      <span title={r.saved?.position ? displayDate(r.saved.position.observedAt, locale) : undefined}>
        {r.saved ? positionText(r.saved.position, t) : (r.position ?? '–')}
        {tracking && (
          <span className="kl-inline-delta">
            <Movement value={r.delta} />
          </span>
        )}
      </span>
    ),
  }
  const difficulty: Column<Entry> = {
    id: 'difficulty',
    title: t('kwDifficulty'),
    sort: (r) => r.metrics?.difficulty ?? -1,
    display: (r) => (r.metrics?.difficulty == null ? '–' : <Score value={r.metrics.difficulty} />),
  }
  const status: Column<Entry> = { id: 'status', title: t('status'), display: (r) => <Status row={r} /> }
  const trend: Column<Entry> = {
    id: 'trend',
    title: t(tracking ? (rows[0]?.saved ? 'klHistory' : 'klWeeks') : 'klTrend'),
    display: (r) => <Spark tracking={tracking} row={r} />,
  }
  if (tracking)
    columns.push(
      position,
      { id: 'delta', title: t('klChange'), display: (r) => <Movement value={r.delta} /> },
      {
        id: 'url',
        title: t('klURL'),
        display: (r) =>
          r.url ? (
            <div title={r.url} className="kl-url">
              {r.url}
            </div>
          ) : (
            '–'
          ),
      },
      volume,
      trend,
    )
  else if (preset === 'potenzial')
    columns.push(
      volume,
      {
        id: 'potential',
        title: t('klPotential3'),
        numeric: true,
        mobile: true,
        display: (r) => {
          const clicks = estimateClicks(r.metrics?.volume, 3)
          return clicks == null ? (
            '–'
          ) : (
            <span title={t('klScenario')}>
              {t('klEstimate', { count: clicks.toLocaleString(locale) })}
            </span>
          )
        },
      },
      { id: 'cpc', title: t('klCost'), numeric: true, display: (r) => currency(r.metrics?.cpc, locale) },
      difficulty,
    )
  else if (preset === 'ranking')
    columns.push(
      position,
      volume,
      { id: 'change', title: t('klMoM'), display: (r) => <Movement value={r.change} percent /> },
      status,
    )
  else
    columns.push(
      { id: 'intent', title: t('klIntent'), display: (r) => <IntentBadge intent={r.metrics?.intent} /> },
      volume,
      trend,
      difficulty,
      position,
      status,
    )
  const secondary = columns.filter((c) => !c.mobile && c.id !== 'delta')
  columns.push({
    id: 'expand',
    title: t('kwDetails'),
    header: <span className="kl-expand sr">{t('kwDetails')}</span>,
    mobile: true,
    display: (r) => (
      <Button
        className="kl-expand"
        variant="ghost"
        icon={detail === r.id ? 'up' : 'expand'}
        aria-expanded={detail === r.id}
        aria-label={t('klExpand', { phrase: r.phrase })}
        onClick={() => expand(detail === r.id ? undefined : r.id)}
      />
    ),
  })
  return (
    <DataTable
      detail={(r) =>
        r.id === detail && (
          <dl className="kl-more">
            {r.lists.length > 0 && (
              <div>
                <dt>{t('kwLists')}</dt>
                <dd>{r.lists.join(' · ')}</dd>
              </div>
            )}
            {r.saved && (
              <div>
                <dt>{t('kwMarket')}</dt>
                <dd>
                  <MarketInfo row={r.saved} />
                </dd>
              </div>
            )}
            {r.saved && (
              <div>
                <dt>{t('krOrigin')}</dt>
                <dd>
                  <Origin row={r.saved} />
                </dd>
              </div>
            )}
            {tracking && r.saved?.position && (
              <div>
                <dt>{t('checkedAt')}</dt>
                <dd>{displayDate(r.saved.position.observedAt, locale)}</dd>
              </div>
            )}
            {secondary.map((c) => (
              <div key={c.id}>
                <dt>{c.title}</dt>
                <dd>{c.display(r)}</dd>
              </div>
            ))}
          </dl>
        )
      }
      caption={t(tracking ? 'rankings' : 'keywordLibrary')}
      rows={rows}
      columns={columns}
      identify={(r) => r.id}
      empty={empty}
      serverSort={{
        column: filter.order,
        descending: filter.desc,
        change: (column, desc) => sort(Criterion.parse(column), desc),
      }}
    />
  )
}
