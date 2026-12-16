import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, DataTable, Field, Panel, Select } from '@crawlfoundry/ui'
import { PageKnowledge } from './content-knowledge.tsx'
import { SearchPerformance } from './content-search.tsx'
import { Sources, useObservedPages, useSearchData } from './content-source.tsx'
import { usePage } from './context.ts'
import { searchValue } from './search-performance-detail.tsx'

// Keep unaudited paths in memory. An audit URL identifier may only come from
// the same workspace's observed inventory, never from a Search Console row.
export function GoogleInventory() {
  const { t, site, locale, openSite } = usePage()
  const summary = site.latest?.source === 'sample' ? null : site.latest
  const data = useSearchData(summary)
  const directory = useObservedPages(summary)
  const pages = useMemo(() => new Map(directory.pages?.map((row) => [row.path, row])), [directory.pages])
  const rows = useMemo(data.landings, [data.landings])
  const [path, select] = useState('')
  const [filter, change] = useState('all')
  const [text, find] = useState('')
  const [shown, show] = useState(20)
  const detail = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (path) detail.current?.focus()
  }, [path])
  const note = summary ? (directory.pages ? 'ctOutsideAudit' : 'ctAuditUnknown') : 'gpNoAudit'
  const audit = (
    <Button variant="link" onClick={() => openSite(site, '/audit')}>
      {t('goAudit')}
    </Button>
  )
  if (path && !pages.has(path)) {
    const { row, matches } = data.values(path)
    const address = row?.name ?? matches[0]?.query.page
    return (
      <>
        <div ref={detail} tabIndex={-1}>
          <Panel
            title={<bdi>{path}</bdi>}
            tools={
              <Button icon="left" variant="link" onClick={() => select('')}>
                {t('ctGoogleList')}
              </Button>
            }
          >
            <div className="ct-empty">
              <span>{t(note)}</span>
              {audit}
              {site.modules?.includes('knowledge') && <PageKnowledge path={path} />}
            </div>
            <Sources summary={null} data={data} />
          </Panel>
        </div>
        <SearchPerformance page={{ path, address }} summary={summary} data={data} />
      </>
    )
  }
  const needle = text.trim().toLowerCase()
  const matches = rows.filter(
    (item) =>
      (!needle || item.path.toLowerCase().includes(needle)) &&
      (filter === 'all' ||
        (filter === 'drops' && (item.declining || item.losingPosition)) ||
        (filter === 'overlap' && item.matches.some((match) => match.others.length)) ||
        (filter === 'missing' && directory.pages && !pages.has(item.path))),
  )
  return (
    <Panel title={t('ctGoogleList')} tools={!summary && audit} className="ct-landings">
      <div className="ct-empty ct-landing-filter">
        <span>
          {t('ctLandingScope')} {!summary && <span>{t('gpNoAudit')}</span>}
        </span>
        <Field label={t('ctFilterPath')} value={text} change={find} maxLength={1024} />
        <Select
          label={t('pageSelection')}
          value={filter}
          change={change}
          options={[
            { value: 'all', label: t('ctAll') },
            { value: 'drops', label: t('ctDrops') },
            { value: 'overlap', label: t('ctCompeting') },
            ...(directory.pages ? [{ value: 'missing', label: t('ctOutsideAudit') }] : []),
          ]}
        />
      </div>
      {directory.status}
      {data.report && (
        <DataTable
          rows={matches.slice(0, shown)}
          identify={(item) => item.path}
          caption={t('ctGoogleList')}
          empty={<p className="feature-pad">{t(rows.length ? 'noHits' : 'ctNoLandings')}</p>}
          columns={[
            {
              id: 'path',
              title: t('ctContent'),
              mobile: true,
              display: (item) => {
                const page = pages.get(item.path)
                return (
                  <div className="ct-name">
                    <Button
                      variant="link"
                      onClick={() =>
                        page && summary
                          ? openSite(site, '/content', {
                              report: summary.auditId,
                              url: page.urlId,
                              ansicht: 'leistung',
                              quelle: 'g',
                            })
                          : select(item.path)
                      }
                    >
                      <bdi>{item.path}</bdi>
                    </Button>
                    {summary && (
                      <span className="sub">
                        {page ? page.facts?.title || t('ctCrawlList') : t(note)}
                      </span>
                    )}
                    {(item.declining || item.losingPosition) && (
                      <Badge tone="red">{t(item.declining ? 'ctFalling' : 'ctLower')}</Badge>
                    )}
                    {item.matches.some((match) => match.others.length) && (
                      <Badge>{t('ctCompeting')}</Badge>
                    )}
                    {!item.row && <span className="sub">{t('ctPairOnly')}</span>}
                  </div>
                )
              },
            },
            {
              id: 'clicks',
              title: t('msClicks'),
              numeric: true,
              mobile: true,
              display: ({ row, previous }) => (
                <div>
                  {row?.clicks.toLocaleString(locale) ?? '–'}
                  {previous && (
                    <div className="sub">
                      {t('msPrevious')} · {previous.clicks.toLocaleString(locale)}
                    </div>
                  )}
                </div>
              ),
            },
            {
              id: 'impressions',
              title: t('msImpressions'),
              numeric: true,
              display: ({ row }) => row?.impressions.toLocaleString(locale) ?? '–',
            },
            {
              id: 'position',
              title: t('msPosition'),
              numeric: true,
              display: ({ row }) => searchValue('position', row?.position ?? null, locale),
            },
          ]}
        />
      )}
      {data.report && (
        <div className="ct-empty">
          <span role="status">{t('ctFound', { count: matches.length })}</span>
          {matches.length > shown && <Button onClick={() => show(shown + 20)}>{t('more')}</Button>}
        </div>
      )}
      {data.report?.unavailable?.includes('page') && (
        <p className="ct-empty">{t('gpUnavailable', { groups: t('msPage') })}</p>
      )}
      {data.report?.limited?.includes('page') && <p className="ct-empty">{t('gpLimited')}</p>}
      <Sources summary={summary} data={data} />
    </Panel>
  )
}
