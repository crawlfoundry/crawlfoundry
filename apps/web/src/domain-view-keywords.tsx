import { MetricMoney } from './order-money.tsx'
import { useState, type ReactNode } from 'react'
import { useCommand } from './feature-state.tsx'
import { useFreeTask } from './free-task.ts'
import type { Column } from '@crawlfoundry/ui'
import type { Intent } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import { CutAddress } from './cut-address.tsx'
import { serpLabel } from './rankings-serp-types.ts'
import {
  difficultyTone,
  pageKey,
  positionTone,
  type Ranked,
  type Zone,
} from '@crawlfoundry/contracts/domain-view'
import { Spark, Swatch } from './domain-view-charts.tsx'
import {
  Delta,
  FullList,
  Num,
  Table,
  pickColumn,
  useChosen,
  usePickColumn,
  type Chosen,
  type ListId,
  type ServerList,
} from './domain-view-parts.tsx'
import { supplierNames } from '@crawlfoundry/contracts/data-suppliers'
import type { Shared } from './domain-view-model.ts'
import type { useKeywordSource } from './domain-view-supplied.tsx'
import { useWindow } from './domain-view-open.ts'
import { AdoptionBar } from './keyword-window.tsx'
import { regionParams } from './keyword-region.ts'

export const bandColors = [
  'var(--viz-rank-1)',
  'var(--viz-rank-2)',
  'var(--viz-rank-3)',
  'var(--viz-rank-4)',
  'var(--viz-rank-5)',
]
export const intentStyle = {
  informational: { label: 'dvIntentInformational', color: 'var(--viz-info)' },
  navigational: { label: 'dvIntentNavigational', color: 'var(--viz-domain-7)' },
  commercial: { label: 'dvIntentCommercial', color: 'var(--viz-warn)' },
  transactional: { label: 'dvIntentTransactional', color: 'var(--viz-domain-2)' },
} as const satisfies Record<Intent, { label: Label; color: string }>
export const zoneStyle = {
  top: { label: 'dvZoneTop', color: 'var(--viz-good)' },
  strike: { label: 'dvZoneStrike', color: 'var(--viz-info)' },
  page2: { label: 'dvZonePage2', color: 'var(--viz-warn)' },
  far: { label: 'dvZoneFar', color: 'var(--viz-neutral)' },
} as const satisfies Record<Zone, { label: Label; color: string }>

// ---------------------------------------------------------------------------
// Keyword tables.
export function keywordColumns(
  shared: Shared,
  t: ReturnType<typeof usePage>['t'],
  options: {
    serp?: boolean
    gain?: boolean
    full?: boolean
    // Names the supplier of a figure, once there are two.
    source?: ReturnType<typeof useKeywordSource>
  } = {},
): Column<Ranked & { gain?: number; gap?: number | null }>[] {
  const { fmt } = shared
  const source = options.source ?? ((_: Ranked, __: string, value: ReactNode) => value)
  // The second supplier delivers neither, so its list borrows them and says from whom.
  const lent = (title: 'dvIntent' | 'dvSerp') =>
    t(title) + (shared.foreign && shared.supplied?.held ? ' · ' + supplierNames.dataforseo : '')
  const money = (r: Ranked) =>
    r.cpcMinor == null || !r.currency ? (
      '–'
    ) : r.currency === 'USD' ? (
      <MetricMoney value={r.cpcMinor / 100} rate={fmt.eurPerUsd} />
    ) : (
      new Intl.NumberFormat(shared.locale, { style: 'currency', currency: r.currency }).format(
        r.cpcMinor / 100,
      )
    )
  return [
    {
      id: 'phrase',
      title: t('dvKeyword'),
      mobile: true,
      sort: (r) => r.phrase,
      display: (r) => (
        <span className="dv-kw" title={r.phrase}>
          <bdi>{r.phrase}</bdi>
          {r.branded && (
            <span className="dv-mark" title={t('dvBrandInfo')}>
              ®
            </span>
          )}
        </span>
      ),
    },
    {
      id: 'position',
      title: t('dvPos'),
      numeric: true,
      mobile: true,
      sort: (r) => r.position,
      display: (r) => (
        <span className="dv-pos">
          <Num text={String(r.position)} tone={positionTone(r.position)} />
          {r.change && r.change.state !== 'same' && (
            <Delta
              value={r.change.state === 'new' ? 1 : r.change.state === 'up' ? 1 : -1}
              text={
                r.change.state === 'new' ? t('dvNew') : r.change.by ? String(Math.abs(r.change.by)) : ''
              }
            />
          )}
        </span>
      ),
    },
    {
      id: 'volume',
      title: t('dvVolume'),
      numeric: true,
      sort: (r) => r.volume ?? -1,
      display: (r) => source(r, 'volume', fmt.big(r.volume)),
    },
    ...(options.gain
      ? [
          {
            id: 'gain',
            title: t('dvGain'),
            numeric: true,
            sort: (r: Ranked & { gain?: number }) => r.gain ?? 0,
            display: (r: Ranked & { gain?: number }) => (
              <Num text={'+' + fmt.big(r.gain ?? 0)} tone="good" />
            ),
          },
        ]
      : [
          {
            id: 'traffic',
            title: t('dvTraffic'),
            numeric: true,
            sort: (r: Ranked) => r.traffic ?? -1,
            display: (r: Ranked) => source(r, 'traffic', fmt.big(r.traffic)),
          },
        ]),
    {
      id: 'kd',
      title: t('dvKd'),
      numeric: true,
      sort: (r) => r.difficulty ?? -1,
      display: (r) =>
        source(
          r,
          'difficulty',
          <Num
            text={r.difficulty == null ? '–' : String(r.difficulty)}
            tone={difficultyTone(r.difficulty)}
            title={options.source ? undefined : t('dvKdInfo')}
          />,
        ),
    },
    ...(options.gain
      ? [
          {
            id: 'gap',
            title: t('dvLinkGap'),
            numeric: true,
            sort: (r: Ranked & { gap?: number | null }) => r.gap ?? -999,
            display: (r: Ranked & { gap?: number | null }) =>
              r.gap == null ? (
                '–'
              ) : (
                <Num
                  text={(r.gap > 0 ? '−' : '+') + Math.abs(r.gap)}
                  tone={r.gap > 15 ? 'bad' : r.gap > 0 ? 'warn' : 'good'}
                  title={t('dvLinkGapInfo')}
                />
              ),
          },
        ]
      : []),
    ...(options.full
      ? [
          {
            id: 'intent',
            title: lent('dvIntent'),
            sort: (r: Ranked) => r.intent ?? '',
            display: (r: Ranked) =>
              r.intent ? (
                <span className="dv-intent">
                  <Swatch color={intentStyle[r.intent].color} />
                  {t(intentStyle[r.intent].label)}
                </span>
              ) : (
                '–'
              ),
          },
          {
            id: 'cpc',
            title: t('dvCpc'),
            numeric: true,
            sort: (r: Ranked) => r.cpcMinor ?? -1,
            display: money,
          },
          {
            id: 'trend',
            title: t('dvVolumeTrend'),
            display: (r: Ranked) => (
              <span className="dv-cell-spark" title={t('dvVolumeTrendInfo')}>
                <Spark values={r.trend} color="var(--viz-info)" />
              </span>
            ),
          },
        ]
      : []),
    ...(options.serp
      ? [
          {
            id: 'serp',
            title: lent('dvSerp'),
            sort: (r: Ranked) => r.serpTypes.length,
            display: (r: Ranked) => (
              <span className="dv-serp" title={r.serpTypes.map((s) => serpLabel(s, t)).join(', ')}>
                {r.serpTypes.length ? r.serpTypes.length : '–'}
              </span>
            ),
          },
        ]
      : []),
    {
      id: 'url',
      title: t('dvPage'),
      sort: (r) => r.url ?? r.host,
      display: (r) =>
        r.url ? (
          <a className="dv-url" href={r.url} target="_blank" rel="noreferrer noopener" title={r.url}>
            {shared.multipleHosts ? pageKey(r.url) : pathLabel(r.url)}
          </a>
        ) : (
          <CutAddress host={r.host} />
        ),
    },
  ]
}
export const pathLabel = (url: string) => {
  try {
    const u = new URL(url)
    return u.pathname === '/' ? u.hostname.replace(/^www\./, '') : u.pathname
  } catch {
    return url
  }
}

export function KeywordTable<T extends Ranked>({
  shared,
  rows,
  caption,
  columns,
}: {
  shared: Shared
  rows: T[]
  caption: string
  columns: Column<T>[]
}) {
  const { t } = usePage()
  const chosen = useChosen()
  const { allowed } = useWindow().state
  const pick = usePickColumn<T>(
    chosen,
    rows.map((r) => r.phrase),
    (r) => r.phrase,
    (r) => r.phrase,
  )
  return (
    <>
      <Table
        caption={caption}
        rows={rows}
        columns={allowed ? [pick, ...columns] : columns}
        identify={(r) => r.phrase}
      />
      <PageBar
        shared={shared}
        chosen={chosen}
        opportunity={
          chosen.chosen.length === 1 ? rows.find((r) => r.phrase === chosen.chosen[0]) : undefined
        }
      />
      {allowed && <span className="sr">{t('dvChooseHint')}</span>}
    </>
  )
}

// A subject must fit 200 characters and cannot contain spaces.
async function chanceSubject(domain: string, phrase: string) {
  const key = domain + ':' + encodeURIComponent(phrase.toLowerCase())
  if (key.length <= 200) return 'chance:' + key
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return (
    'chance:' + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  )
}

export function useChanceTask(shared: Shared, row: (Ranked & { gain?: number }) | undefined) {
  const { t } = usePage()
  const tasks = useFreeTask()
  const [notice, setNotice] = useState<{ phrase: string; text: string }>()
  const { run, pending, problem } = useCommand(row?.phrase)
  const day = shared.docs.target?.keywords?.date ?? shared.docs.ranked?.date
  if (!tasks.offered || !shared.own || !row || row.gain === undefined || !day) return {}
  const { phrase, position, volume, gain, url } = row
  const start = () => {
    setNotice(undefined)
    run(
      async () =>
        tasks.create({
          subject: await chanceSubject(shared.domain, phrase),
          goal: t('dvChanceGoal', { keyword: phrase }),
          rationale: t('dvChanceWhy', { gain: shared.fmt.int(gain) }),
          pages: url && url.length <= 1024 ? [url] : [],
          measuredAt: Date.parse(day + 'T00:00:00Z'),
          evidence: [
            { label: t('dvPosition'), value: shared.fmt.int(position) },
            { label: t('dvVolume'), value: shared.fmt.int(volume) },
            { label: t('dvGain'), value: t('dvGainVisits', { count: shared.fmt.int(gain) }) },
          ],
        }),
      ({ status }) => {
        const labels = {
          created: 'dvChanceCreated',
          same: 'dvChanceSame',
          dismissed: 'dvChanceDismissed',
        } as const
        setNotice({ phrase, text: t(labels[status]) })
      },
    )
  }
  return {
    task: { run: start, busy: pending },
    note: problem ?? (notice?.phrase === phrase && <span role="status">{notice.text}</span>),
  }
}

// The shared bar for the keywords chosen on the page.
function PageBar({
  shared,
  chosen,
  opportunity,
}: {
  shared: Shared
  chosen: Chosen
  opportunity?: (Ranked & { gain?: number }) | undefined
}) {
  const chance = useChanceTask(shared, opportunity)
  const compare = useCompare(shared)
  return (
    <AdoptionBar
      state={useWindow().state}
      phrases={chosen.chosen}
      chosen={chosen}
      compare={compare}
      task={chance.task}
      extra={chance.note}
    />
  )
}
// Compares the ranking domains of one keyword in the competitor analysis.
export function useCompare(shared: Shared) {
  const { site, openSite, search } = usePage()
  return (phrase: string) =>
    openSite(site, '/domains', {
      cpView: 'keywords',
      kwText: phrase,
      ...regionParams(shared.market),
      zeit: search.zeit,
    })
}

// A full keyword list with selection in its tab.
export function KeywordList<T extends Ranked>({
  shared,
  list,
  title,
  rows,
  server,
  columns,
  fallback,
  tools,
}: {
  shared: Shared
  list: ListId
  title: string
  rows: T[]
  server?: ServerList<T> | undefined
  columns: Column<T>[]
  fallback: string
  tools?: ReactNode
}) {
  const { t } = usePage()
  const chosen = useChosen()
  const { allowed } = useWindow().state
  const sorts = Object.fromEntries(columns.flatMap((c) => (c.sort ? [[c.id, c.sort]] : [])))
  return (
    <FullList
      shared={shared}
      list={list}
      title={title}
      rows={rows}
      server={server}
      columns={(page) =>
        allowed
          ? [
              pickColumn<T>(
                t,
                chosen,
                page.map((r) => r.phrase),
                (r) => r.phrase,
                (r) => r.phrase,
              ),
              ...columns,
            ]
          : columns
      }
      sorts={sorts}
      text={(r) => r.phrase + ' ' + (r.url ?? r.host)}
      fallback={fallback}
      identify={(r) => r.phrase}
      tools={tools}
      after={<PageBar shared={shared} chosen={chosen} />}
    />
  )
}
