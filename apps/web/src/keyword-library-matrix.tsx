import { Badge, Button, DataTable, Segments, type Column } from '@crawlfoundry/ui'
import type {
  BulkFilter,
  KeywordMatrix,
  KeywordMatrixQuery,
  MatrixAxis,
} from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import type { Entry } from './keyword-library-data.ts'
import type { Translate } from './messages.ts'

export function toBulkFilter(q: BulkFilter): BulkFilter {
  const out: BulkFilter = {}
  if (q.since !== undefined) out.since = q.since
  if (q.daily !== undefined) out.daily = q.daily
  if (q.rankDepth !== undefined) out.rankDepth = q.rankDepth
  if (q.focus !== undefined) out.focus = q.focus
  if (q.url !== undefined) out.url = q.url
  if (q.text !== undefined) out.text = q.text
  if (q.origin !== undefined) out.origin = q.origin
  if (q.list !== undefined) out.list = q.list
  if (q.listId !== undefined) out.listId = q.listId
  if (q.topic !== undefined) out.topic = q.topic
  if (q.topicState !== undefined) out.topicState = q.topicState
  if (q.intent !== undefined) out.intent = q.intent
  if (q.priority !== undefined) out.priority = q.priority
  if (q.positionBand !== undefined) out.positionBand = q.positionBand
  if (q.market !== undefined) out.market = q.market
  if (q.device !== undefined) out.device = q.device
  if (q.language !== undefined) out.language = q.language
  if (q.tracked !== undefined) out.tracked = q.tracked
  return out
}

export function useKeywordMatrix(query: KeywordMatrixQuery, enabled = true) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['keyword-matrix', query],
    async (signal) => {
      const res = await client.keywordMatrix(query, signal)
      if (res.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      return res
    },
    enabled,
  )
}

export function buildExampleMatrix(
  rows: Entry[],
  axis: MatrixAxis,
  workspaceId: KeywordMatrix['workspaceId'],
): KeywordMatrix {
  const columns =
    axis === 'intent'
      ? ['informational', 'navigational', 'commercial', 'transactional', 'unknown']
      : ['top3', 'pos4_10', 'pos11_20', 'pos21_plus', 'unranked']
  const buckets = new Map<string, Map<string, { count: number; volume: number }>>()
  const totals = new Map<string, { count: number; volume: number }>()
  let totalCount = 0
  let totalVol = 0

  for (const row of rows) {
    const topic = row.saved ? (row.saved.topic ?? '') : (row.lists[0] ?? '')
    const vol = row.metrics?.volume ?? 0
    const col =
      axis === 'intent'
        ? (row.metrics?.intent ?? 'unknown')
        : row.position === null
          ? 'unranked'
          : row.position <= 3
            ? 'top3'
            : row.position <= 10
              ? 'pos4_10'
              : row.position <= 20
                ? 'pos11_20'
                : 'pos21_plus'
    totalCount++
    totalVol += vol
    const t = totals.get(topic) ?? { count: 0, volume: 0 }
    t.count++
    t.volume += vol
    totals.set(topic, t)

    let byCol = buckets.get(topic)
    if (!byCol) {
      byCol = new Map()
      buckets.set(topic, byCol)
    }
    const cell = byCol.get(col) ?? { count: 0, volume: 0 }
    cell.count++
    cell.volume += vol
    byCol.set(col, cell)
  }

  const matrixRows = [...totals.entries()]
    .sort(([a], [b]) => {
      if (!a && b) return 1
      if (a && !b) return -1
      return a.localeCompare(b)
    })
    .slice(0, 200)
    .map(([key, t]) => {
      const byCol = buckets.get(key)
      return {
        topic: key || null,
        total: t.count,
        volume: t.volume,
        cells: columns.map((column) => {
          const hit = byCol?.get(column)
          return { column, count: hit?.count ?? 0, volume: hit?.volume ?? 0 }
        }),
      }
    })

  return {
    workspaceId,
    axis,
    columns,
    total: totalCount,
    volume: totalVol,
    rows: matrixRows,
  }
}

function columnLabel(column: string, axis: MatrixAxis, t: Translate) {
  if (axis === 'intent') {
    switch (column) {
      case 'informational':
        return t('klInfo')
      case 'navigational':
        return t('klBrand')
      case 'commercial':
        return t('kwIntentCommercial')
      case 'transactional':
        return t('kwIntentTransactional')
      default:
        return t('kwMissing')
    }
  }
  switch (column) {
    case 'top3':
      return t('klPosTop3')
    case 'pos4_10':
      return t('klPos4_10')
    case 'pos11_20':
      return t('klPos11_20')
    case 'pos21_plus':
      return t('klPos21Plus')
    default:
      return t('klPosUnranked')
  }
}

export function MatrixView({
  axis,
  changeAxis,
  filter,
  example,
  exampleRows,
  onDrillDown,
  empty,
}: {
  axis: MatrixAxis
  changeAxis: (axis: MatrixAxis) => void
  filter: BulkFilter
  example: boolean
  exampleRows: Entry[]
  onDrillDown: (topic: string | null, axis: MatrixAxis, column?: string) => void
  empty: React.ReactNode
}) {
  const { t, locale, site } = usePage()
  const query = useKeywordMatrix({ filter: toBulkFilter(filter), axis }, !example)

  function renderMatrix(matrix: KeywordMatrix) {
    if (matrix.rows.length === 0) return <>{empty}</>
    const columns: Column<KeywordMatrix['rows'][number]>[] = [
      {
        id: 'topic',
        title: t('kwTopic'),
        mobile: true,
        display: (row) => (
          <Button variant="link" onClick={() => onDrillDown(row.topic, axis)}>
            {row.topic ?? t('klNoTopic')}
          </Button>
        ),
      },
      ...matrix.columns.map((col, idx): Column<KeywordMatrix['rows'][number]> => {
        const label = columnLabel(col, matrix.axis, t)
        return {
          id: 'col_' + col,
          title: label,
          numeric: true,
          display: (row) => {
            const cell = row.cells[idx]
            if (!cell || cell.count === 0) return '–'
            const topicLabel = row.topic ?? t('klNoTopic')
            return (
              <Button
                variant="ghost"
                aria-label={t('klMatrixDrill', {
                  topic: topicLabel,
                  column: label,
                  count: cell.count.toLocaleString(locale),
                })}
                onClick={() => onDrillDown(row.topic, axis, col)}
              >
                <Badge tone="neutral">{cell.count.toLocaleString(locale)}</Badge>{' '}
                <span className="sub">{cell.volume.toLocaleString(locale)}</span>
              </Button>
            )
          },
        }
      }),
      {
        id: 'total',
        title: t('kwTotal'),
        numeric: true,
        mobile: true,
        display: (row) => (
          <span>
            <strong>{row.total.toLocaleString(locale)}</strong>{' '}
            <span className="sub">{row.volume.toLocaleString(locale)}</span>
          </span>
        ),
      },
    ]

    return (
      <>
        <div className="kl-tools">
          <Segments
            label={t('klMatrixAxis')}
            value={axis}
            change={changeAxis}
            options={[
              { value: 'intent', label: t('klMatrixByIntent') },
              { value: 'position', label: t('klMatrixByPosition') },
            ]}
          />
          <span className="sub">
            {t('klListCount', { count: matrix.total })} · {matrix.volume.toLocaleString(locale)}{' '}
            {t('klMonth')}
          </span>
        </div>
        <div className="kl-matrix">
          <DataTable
            caption={t(axis === 'intent' ? 'klMatrixByIntent' : 'klMatrixByPosition')}
            rows={matrix.rows}
            columns={columns}
            identify={(row) => row.topic ?? '__unassigned__'}
            empty={empty}
          />
        </div>
      </>
    )
  }

  if (example) return renderMatrix(buildExampleMatrix(exampleRows, axis, site.workspaceId))
  return <ResultPanel query={query}>{renderMatrix}</ResultPanel>
}
