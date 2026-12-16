import { useState } from 'react'
import { Button, Table } from '@crawlfoundry/ui'
import type { RankCampaign, RankHistory } from '@crawlfoundry/contracts/rank-campaigns'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { periodStart } from './period.ts'
import { utc } from './rank-campaign-form.tsx'
import { Point } from './ranking-evidence.tsx'
import { periodRuns, validMatrix } from './ranking-export-data.ts'
import { ExportCampaign } from './ranking-export.tsx'

const columns = 12
type Props = { campaign: RankCampaign; history: RankHistory }

export function CampaignPositions({ campaign, history }: Props) {
  const { search, t } = usePage()
  const start = periodStart(search.zeit ?? '30')
  const runs = periodRuns(history.runs, start)
  if (!runs.length) return <p className="sub">{t('rcOutOfRange')}</p>
  return (
    <Window key={start + '-' + runs[0]?.order.id} campaign={campaign} history={{ ...history, runs }} />
  )
}

function Window({ campaign, history }: Props) {
  const [offset, setOffset] = useState(0)
  const { t, client, locale, site } = usePage()
  const { runs, phrases } = history
  const { id, keywords } = campaign
  const page = runs.slice(offset, offset + columns).reverse()
  const ids = page.map((run) => run.order.id)
  const query = useSiteQuery(
    ['rank-campaigns', id, 'matrix', page.map(({ order }) => [order.id, order.state])],
    async (signal) => {
      const data = await client.campaignMatrix(id, ids, signal)
      if (!validMatrix(campaign, phrases, ids, site.workspaceId, data))
        throw new RequestError('forbidden')
      return data.items
    },
  )
  const format = new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
  })
  return (
    <>
      <div className="actions">
        <strong>{t('rcPositions')}</strong>
        <ExportCampaign campaign={campaign} history={history} />
        {runs.length > columns && (
          <>
            <Button
              variant="link"
              disabled={offset + columns >= runs.length}
              onClick={() => setOffset(offset + columns)}
            >
              {t('rcOlder')}
            </Button>
            <Button variant="link" disabled={!offset} onClick={() => setOffset(offset - columns)}>
              {t('rcNewer')}
            </Button>
          </>
        )}
      </div>
      <p className="sub">{t('rcCells')}</p>
      <ResultPanel query={query}>
        {(items) => {
          const rows = new Map(items.map((item) => [item.row.id, item]))
          return (
            <div className="rn-matrix" tabIndex={0} role="region" aria-label={t('rcPositions')}>
              <Table caption={t('rcPositions')}>
                <thead>
                  <tr>
                    <th scope="col">{t('keyword')}</th>
                    {page.map(({ scheduledAt, order }) => (
                      <th key={order.id} scope="col">
                        <time
                          title={utc(scheduledAt, locale)}
                          dateTime={new Date(scheduledAt).toISOString()}
                        >
                          {format.format(scheduledAt)}
                        </time>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {keywords.map((key) => {
                    const item = rows.get(key)
                    return (
                      <tr key={key}>
                        <th scope="row">{item?.row.phrase ?? t('rcRemoved')}</th>
                        {ids.map((order, i) => (
                          <td key={order}>
                            {item ? <Point row={item.row} reading={item.points[i] ?? undefined} /> : '–'}
                          </td>
                        ))}
                      </tr>
                    )
                  })}
                </tbody>
              </Table>
            </div>
          )
        }}
      </ResultPanel>
    </>
  )
}
