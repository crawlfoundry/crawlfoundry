import { Badge, Button, DataTable, type Column } from '@crawlfoundry/ui'
import type { BulkFilter, KeywordMatrix, KeywordMatrixQuery } from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { useStages } from './keyword-library-stages.ts'
import { manyValue } from './rankings-data.ts'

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

export function MatrixView({
  filter,
  onDrillDown,
  empty,
}: {
  filter: BulkFilter
  onDrillDown: (topic: string | null, column?: string) => void
  empty: React.ReactNode
}) {
  const { t, locale } = usePage()
  const stages = useStages()
  const query = useKeywordMatrix({ filter, axis: 'status' })
  const volume = (value: number | null) => value?.toLocaleString(locale) ?? '–'

  function renderMatrix(matrix: KeywordMatrix) {
    if (matrix.rows.length === 0) return <>{empty}</>
    const columns: Column<KeywordMatrix['rows'][number]>[] = [
      {
        id: 'topic',
        title: t('kwTopic'),
        mobile: true,
        display: (row) => (
          <Button variant="link" onClick={() => onDrillDown(row.topic)}>
            {row.topic ?? t('klNoTopic')}
          </Button>
        ),
      },
      ...matrix.columns.map((col, idx): Column<KeywordMatrix['rows'][number]> => {
        const label = stages.label(col)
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
                onClick={() => onDrillDown(row.topic, col)}
              >
                <Badge tone="neutral">{cell.count.toLocaleString(locale)}</Badge>{' '}
                <span className="sub">{volume(cell.volume)}</span>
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
            <span className="sub">{volume(row.volume)}</span>
          </span>
        ),
      },
    ]

    return (
      <>
        <div className="kl-tools">
          <span className="sub">
            {t('klListCount', { count: matrix.total })} · {volume(matrix.volume)} {t('klMonth')}
          </span>
        </div>
        <div className="kl-matrix">
          <DataTable
            caption={t('klMatrixByStage')}
            rows={matrix.rows}
            columns={columns}
            identify={(row) => manyValue(row.topic)}
            empty={empty}
          />
        </div>
      </>
    )
  }

  return <ResultPanel query={query}>{renderMatrix}</ResultPanel>
}
