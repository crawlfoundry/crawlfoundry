import { ClickPrice } from './order-money.tsx'
import { useState, type ReactNode } from 'react'
import { Badge, Button, Dialog, Icon, Pager, Segments, Table } from '@crawlfoundry/ui'
import type { Detail, KeywordRow, Position } from '@crawlfoundry/contracts/keywords'
import { displayDate, usePage } from './context.ts'
import { nationalAtPlace, readingLabel } from './keyword-library-data.ts'
import { useLibrary } from './keyword-library-query.ts'
import { DifficultyBar } from './keyword-library-table.tsx'
import { intentName, positionText } from './keyword-library-view.tsx'
import { ObservedResults } from './ranking-evidence.tsx'
import { detailPagerText } from './keyword-detail-pager.ts'
import { Paged } from './paged.tsx'

type MetricReading = Detail['metricsHistory'][number]
const sourceIcons = { manual: 'edit', file: 'document', provider: 'download' } as const
// The source as a small symbol; its name stays in the tooltip and for screen readers.
function Source({ source }: { source: Position['source'] }) {
  const { t } = usePage()
  const name = t(readingLabel(source))
  return (
    <span className="kp-source" title={name}>
      <Icon name={sourceIcons[source]} />
      <span className="sr">{name}</span>
    </span>
  )
}
// The target page as a path, shortened, with the full address in the tooltip.
function PagePath({ url }: { url: string | null }) {
  if (!url) return <span className="kt-nil">–</span>
  const path = decodeURIComponent(new URL(url).pathname)
  return (
    <a className="kp-path" href={url} target="_blank" rel="noopener noreferrer" title={url}>
      {path}
    </a>
  )
}
const key = ({ source, observedAt }: Pick<Position, 'source' | 'observedAt'>) =>
  source + '-' + observedAt

// Every stored position and every stored measurement of figures, ten per page.
// A measurement opens as a dialog with all its values.
export function HistoryCard({ data }: { data: Detail }) {
  const { t, locale } = usePage()
  const [part, setPart] = useState<'positions' | 'metrics'>(
    data.history.length || !data.metricsHistory.length ? 'positions' : 'metrics',
  )
  const [paging, setPaging] = useState({ page: 1, size: 10 })
  const [opened, open] = useState<MetricReading>()
  const rows = part === 'positions' ? data.history : data.metricsHistory
  const pages = Math.max(1, Math.ceil(rows.length / paging.size))
  const page = Math.min(paging.page, pages)
  const from = (page - 1) * paging.size
  const date = (at: number) => displayDate(at, locale)
  return (
    <section className="panel kp-history" aria-label={t('kpHistory')}>
      <header className="kp-chart-head">
        <h2>{t('kpHistory')}</h2>
        <span className="kp-chart-end">
          <Segments
            label={t('kpHistory')}
            value={part}
            change={(next) => {
              setPart(next)
              setPaging({ page: 1, size: paging.size })
            }}
            options={[
              { value: 'positions', label: t('kpPositions') },
              { value: 'metrics', label: t('kwMetrics') },
            ]}
          />
        </span>
      </header>
      {rows.length === 0 ? (
        <p className="kp-none">–</p>
      ) : part === 'positions' ? (
        <div className="kp-table">
          <Table caption={t('kwRankHistory')}>
            <thead>
              <tr>
                <th>{t('checkedAt')}</th>
                <th className="num">{t('kwOrganic')}</th>
                <th>{t('kwUrl')}</th>
                <th className="kp-source-col">
                  <span className="sr">{t('source')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.history.slice(from, from + paging.size).map((p) => (
                <tr key={key(p)}>
                  <td>
                    {p.compact ? (
                      date(p.observedAt)
                    ) : (
                      <ObservedResults row={data.entry} point={p}>
                        {date(p.observedAt)}
                      </ObservedResults>
                    )}
                  </td>
                  <td className="num" title={t('kwDepth') + ' ' + p.depth}>
                    {positionText(p, t)}
                  </td>
                  <td className="kp-path-cell">
                    <PagePath url={p.url} />
                  </td>
                  <td className="kp-source-col">
                    <Source source={p.source} />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <div className="kp-table">
          <Table caption={t('kwHistorical')}>
            <thead>
              <tr>
                <th>{t('checkedAt')}</th>
                <th className="num">{t('kwVolume')}</th>
                <th>{t('kwDifficulty')}</th>
                <th className="num">{t('klCost')}</th>
                <th className="kp-source-col">
                  <span className="sr">{t('source')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.metricsHistory.slice(from, from + paging.size).map((r) => (
                <tr key={key(r)}>
                  <td>
                    <Button
                      variant="link"
                      aria-haspopup="dialog"
                      aria-label={t('kpMetricOpen', { date: date(r.observedAt) })}
                      onClick={() => open(r)}
                    >
                      {date(r.observedAt)}
                    </Button>
                    {nationalAtPlace(data.entry, r.source) && (
                      <span className="sub"> {t('klNational')}</span>
                    )}
                  </td>
                  <td className="num">{r.value.volume?.toLocaleString(locale) ?? '–'}</td>
                  <td>
                    <DifficultyBar value={r.value.difficulty} />
                  </td>
                  <td className="num">
                    <ClickPrice price={r.value.cpc} />
                  </td>
                  <td className="kp-source-col">
                    <Source source={r.source} />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      {rows.length > 10 && (
        <div className="kp-pager">
          <Pager
            page={page}
            pageSize={paging.size}
            total={rows.length}
            sizes={[10, 25, 50, 100]}
            change={(next) => setPaging({ page: next.page, size: next.pageSize })}
            text={detailPagerText(t, locale)}
          />
        </div>
      )}
      {opened && <MeasurementDialog reading={opened} close={() => open(undefined)} />}
    </section>
  )
}

export function MeasurementDialog({ reading, close }: { reading: MetricReading; close: () => void }) {
  const { t, locale } = usePage()
  const v = reading.value
  const facts: [string, ReactNode][] = [
    [t('kwVolume'), v.volume?.toLocaleString(locale) ?? '–'],
    [t('kwDifficulty'), v.difficulty == null ? '–' : String(v.difficulty)],
    [t('kwIntent'), intentName(v.intent, t)],
    [t('klCost'), <ClickPrice key="price" price={v.cpc} />],
    [t('kwCompetition'), v.competition == null ? '–' : v.competition + ' / 100'],
  ]
  return (
    <Dialog
      title={t('kpMeasurement', { date: displayDate(reading.observedAt, locale) })}
      closeLabel={t('close')}
      close={close}
    >
      <div className="kp-measure">
        <Badge>{t(readingLabel(reading.source))}</Badge>
        <dl className="kp-facts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {v.trend.length > 0 && (
          <Paged items={v.trend} most={12}>
            {(shown) => (
              <div className="kp-table">
                <Table caption={t('klMonthDisplay')}>
                  <thead>
                    <tr>
                      <th>{t('klMonthDisplay')}</th>
                      <th className="num">{t('kwVolume')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((p) => (
                      <tr key={p.month}>
                        <td>{p.month.slice(0, 7)}</td>
                        <td className="num">{p.volume.toLocaleString(locale)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            )}
          </Paged>
        )}
      </div>
    </Dialog>
  )
}

// Saved keywords of the same topic, or sharing the longest word of the phrase.
export function RelatedCard({ row }: { row: KeywordRow }) {
  const { t, locale, site, openSite } = usePage()
  const word = row.phrase
    .split(/\s+/)
    .filter((w) => w.length >= 4)
    .sort((a, b) => b.length - a.length)[0]
  const query = useLibrary(
    {
      page: 1,
      size: 9,
      order: 'volume',
      desc: true,
      ...(row.topic ? { topic: row.topic } : word ? { text: word } : {}),
    },
    !!(row.topic || word),
  )
  const items = (query.data?.items ?? []).filter((item) => item.id !== row.id).slice(0, 8)
  return (
    <section className="panel kp-related" aria-label={t('kpRelated')}>
      <header className="kp-chart-head">
        <h2>{t('kpRelated')}</h2>
        {query.data && (
          <span className="sub">{t('kpRelatedBy', { term: row.topic ?? word ?? '' })}</span>
        )}
      </header>
      {items.length === 0 ? (
        <p className="kp-none">–</p>
      ) : (
        <div className="kp-table">
          <Table caption={t('kpRelated')}>
            <thead>
              <tr>
                <th>{t('keyword')}</th>
                <th className="num">{t('kwVolume')}</th>
                <th>{t('kwDifficulty')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <Button
                      variant="link"
                      onClick={() => openSite(site, '/keyword', { term: item.id, origin: 'database' })}
                    >
                      {item.phrase}
                    </Button>
                    {nationalAtPlace(item, item.metrics?.source) && (
                      <div className="sub">
                        {t('klNationalFigures')} · {item.location}
                      </div>
                    )}
                  </td>
                  <td className="num">{item.metrics?.value.volume?.toLocaleString(locale) ?? '–'}</td>
                  <td>
                    <DifficultyBar value={item.metrics?.value.difficulty} />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </section>
  )
}
