import { Button, type Column } from '@crawlfoundry/ui'
import { SearchRowBeside, type SearchRowPage } from '@crawlfoundry/contracts/analytics'
import { usePage, type Page } from './context.ts'
import { metrics } from './analytics-labels.ts'
import { Difference } from './monitor-report-trends.tsx'
import { searchValue, type DetailedSearchRow } from './search-performance-data.ts'

// both: the rows of Google and Bing meet. alone: only Bing has rows.
export type BesideMode = 'both' | 'alone'
type Row = DetailedSearchRow
export type Engine = 'search' | 'bing'
export const engines = { search: 'Google', bing: 'Bing' } as const satisfies Record<Engine, string>

export function EngineName({ id }: { id: Engine }) {
  return (
    <span className="sb-name" data-viz={id}>
      {engines[id]}
    </span>
  )
}

// Who stands further ahead. Every choice shows how many rows it holds.
export function BesideSides({
  value,
  counts,
  total,
  change,
}: {
  value: SearchRowBeside
  counts: NonNullable<SearchRowPage['beside']>['counts'] | undefined
  // All rows without any filter: the largest count that can stand here.
  total: number | undefined
  change: (side: SearchRowBeside) => void
}) {
  const { t, locale } = usePage()
  return (
    <span className="table-quick" role="group" aria-label={t('sbSides')}>
      {SearchRowBeside.options.map((side) => (
        <Button
          key={side}
          variant="ghost"
          className="table-chip"
          aria-pressed={side === value}
          onClick={() => change(side)}
        >
          {t(`sbSide_${side}`)}{' '}
          <b className="sb-count">
            <span aria-hidden="true">{(total ?? 0).toLocaleString(locale)}</span>
            <span>{(counts?.[side] ?? 0).toLocaleString(locale)}</span>
          </b>
        </Button>
      ))}
    </span>
  )
}

const last = 20
const at = (place: number) => 4 + (92 * (Math.min(place, last) - 1)) / (last - 1) + '%'
// Both places on one line from 1 to 20. Everything further back stands at its end.
function Places({ google, bing }: { google: number | null; bing: number | null }) {
  return (
    <svg className="sb-places" aria-hidden="true">
      <line className="rail" x1="0" x2="100%" y1="9" y2="9" />
      {google !== null && bing !== null && (
        <line className="gap" x1={at(google)} x2={at(bing)} y1="9" y2="9" />
      )}
      {google !== null && <circle data-viz="search" cx={at(google)} cy="9" r="6.5" />}
      {bing !== null && <circle data-viz="bing" cx={at(bing)} cy="9" r="5" />}
    </svg>
  )
}

export const besideHeads = (mode: BesideMode, name: string, scale: string) =>
  mode === 'both'
    ? [
        { id: 'name', title: <span className="sr">{name}</span>, span: 1 },
        { id: 'google', title: <EngineName id="search" />, span: 3 },
        { id: 'bing', title: <EngineName id="bing" />, span: 3 },
        { id: 'gap', title: <span className="sub">{scale}</span>, span: 1 },
      ]
    : undefined

// Clicks, change and place at both. On a phone the place stands below the clicks.
export function besideColumns(
  { t, locale }: Pick<Page, 't' | 'locale'>,
  mode: BesideMode,
  name: Column<Row>,
): Column<Row>[] {
  const side = (engine: Engine): Column<Row>[] => {
    const own = engine === 'bing'
    const id = own
      ? (['bingClicks', 'bingClicksChange', 'bingPosition'] as const)
      : (['clicks', 'clicksChange', 'position'] as const)
    const figures = (row: Row) =>
      own
        ? row.bing && { ...row.bing, earlier: row.bing.before?.clicks }
        : row.impressions
          ? { clicks: row.clicks, position: row.position, earlier: row.prior?.clicks }
          : null
    const label = (column: string) => t('sbAt', { column, engine: engines[engine] })
    const place = (row: Row) => searchValue('position', figures(row)?.position ?? null, locale)
    return [
      {
        id: id[0],
        title: t(metrics.clicks),
        sortLabel: label(t(metrics.clicks)),
        header: (
          <>
            <span className="sb-wide">{t(metrics.clicks)}</span>
            <span className="sb-narrow">{engines[engine]}</span>
          </>
        ),
        numeric: true,
        mobile: true,
        sort: (row) => figures(row)?.clicks ?? -1,
        display: (row) => (
          <>
            {searchValue('clicks', figures(row)?.clicks ?? null, locale)}
            <small className="sb-narrow sub">
              {figures(row) ? t('sbPlace', { value: place(row) }) : '\u00a0'}
            </small>
          </>
        ),
      },
      {
        id: id[1],
        title: t('msMovement'),
        sortLabel: label(t('msMovement') + ' · ' + t(metrics.clicks)),
        numeric: true,
        sort: () => 0,
        display: (row) => {
          const found = figures(row)
          return found && <Difference metric="clicks" now={found.clicks} previous={found.earlier} />
        },
      },
      {
        id: id[2],
        title: t('msRanking'),
        sortLabel: label(t('msRanking')),
        numeric: true,
        sort: () => 0,
        display: place,
      },
    ]
  }
  if (mode === 'alone') return [name, ...side('bing')]
  return [
    name,
    ...side('search'),
    ...side('bing'),
    {
      id: 'gap',
      title: t('sbGap'),
      sort: () => 0,
      display: (row) => (
        <Places google={row.impressions ? row.position : null} bing={row.bing?.position ?? null} />
      ),
    },
  ]
}
