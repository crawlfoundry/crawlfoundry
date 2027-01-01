import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { DataTable, Loading, Pager, Segments } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { usePage } from './context.ts'
import type { Shared } from './domain-view-model.ts'
import { LoadProblem } from './evidence.tsx'
import { Outside } from './keyword-window.tsx'
import { pagerText } from './overview-pager.ts'
import { useSuppliedApi } from './supplied-data.ts'

const pageSize = 100
const reasons = {
  no_earlier: 'dvLossNone',
  earlier_partial: 'dvLossEarlier',
  later_partial: 'dvLossLater',
} as const

type Loss = { phrase: string; position: number | null; url: string | null }

// A saved comparison and a supplier report may cover different dates.
export function LostKeywords({ shared }: { shared: Shared }) {
  const { t, locale, site, generation } = usePage()
  const { domain, market, docs } = shared
  const api = useSuppliedApi()
  const [page, change] = useState(1)
  const [source, choose] = useState<'saved' | 'bought'>('saved')
  const report = docs.lostKeywords?.report
  const bought = report?.type === 'lostKeywords' && source === 'bought'
  const query = useQuery({
    queryKey: [
      'dv-lost',
      generation,
      site.workspaceId,
      site.accessRevision,
      domain,
      market,
      docs.ranked?.date,
      page,
    ],
    enabled: !bought,
    retry: false,
    queryFn: ({ signal }) =>
      api.lostKeywords(
        { domain, market, limit: pageSize, ...(page > 1 && { cursor: String((page - 1) * pageSize) }) },
        signal,
      ),
  })
  const saved = query.data
  const rows: Loss[] = bought
    ? report.rows.slice((page - 1) * pageSize, page * pageSize)
    : (saved?.rows ?? [])
  const total = bought ? report.rows.length : (saved?.total ?? 0)
  const dates =
    saved?.earlier &&
    saved.day &&
    !saved.unknown &&
    t('dvLossDates', {
      from: formatDay(saved.earlier.day, locale),
      to: formatDay(saved.day, locale),
      count: shared.fmt.int(total),
    })
  return (
    <div className="kw-body">
      <div className="kw-tools">
        {report?.type === 'lostKeywords' && (
          <Segments<'saved' | 'bought'>
            label={t('mrLostKeywords')}
            options={[
              { value: 'saved', label: t('dvLossSaved') },
              { value: 'bought', label: t('dvLossBought') },
            ]}
            value={source}
            change={(value) => {
              choose(value)
              change(1)
            }}
          />
        )}
        {bought && docs.lostKeywords ? (
          <span className="sub">
            {t('dvStand', { date: formatDay(docs.lostKeywords.date, locale) })}{' '}
            {docs.lostKeywords.partial && t('dvLossPartial')}
          </span>
        ) : (
          <span className="sub">{dates}</span>
        )}
      </div>
      <div className="dv-table kw-rows">
        {!bought && query.isError ? (
          <LoadProblem query={query} />
        ) : !bought && !saved ? (
          <Loading label={t('loading')} />
        ) : !bought && saved?.unknown ? (
          <p className="dv-quiet">{t(reasons[saved.unknown])}</p>
        ) : (
          <DataTable<Loss>
            caption={t('mrLostKeywords')}
            rows={rows}
            identify={(row) => row.phrase}
            empty={<p className="dv-quiet">{t('dvEmpty')}</p>}
            columns={[
              { id: 'phrase', title: t('dvKeyword'), display: (row) => row.phrase },
              {
                id: 'position',
                title: t('dvLossPosition'),
                numeric: true,
                display: (row) => shared.fmt.int(row.position),
              },
              {
                id: 'url',
                title: t('dvPage'),
                display: ({ url }) =>
                  url ? (
                    <span className="kw-page">
                      <bdi className="kw-cut">{url}</bdi>
                      <Outside url={url} />
                    </span>
                  ) : (
                    '–'
                  ),
              },
            ]}
          />
        )}
      </div>
      {total > pageSize && (
        <Pager
          page={page}
          pageSize={pageSize}
          sizes={[pageSize]}
          total={total}
          change={(next) => change(next.page)}
          text={pagerText(t, locale)}
        />
      )}
    </div>
  )
}
