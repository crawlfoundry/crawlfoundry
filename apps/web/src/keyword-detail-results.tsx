import { useState } from 'react'
import { Badge, Button, DataTable, Field, Panel, Segments } from '@crawlfoundry/ui'
import type { Detail, Result } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { Score } from './keyword-library-view.tsx'
import { readingLabel } from './keyword-library-data.ts'
import { calculatorResults } from './keyword-research-examples.ts'
import { exportRows } from './delimited.ts'
import { FeatureValues } from './rank-features-fields.tsx'

export function ExampleResults({ id }: { id: string }) {
  const [shown, show] = useState(false)
  const { t, site, openSite } = usePage()
  const available = id === 'example-k6'
  return (
    <Panel
      className="kl-results kl-preview"
      title={t('kwSerp')}
      tools={<span className="sub">{t('klRegion')}</span>}
    >
      {!available ? (
        <div className="kl-empty">
          <Button
            icon="search"
            onClick={() => openSite(site, '/keyword', { term: 'example-k6', origin: 'database' })}
          >
            {t('klResultSample')}
          </Button>
        </div>
      ) : shown ? (
        <>
          <DataTable
            rows={[...calculatorResults]}
            caption={t('kwSerp')}
            identify={([host]) => host}
            columns={[
              {
                id: 'page',
                title: t('klResultPage'),
                mobile: true,
                display: (r) => (
                  <div className="feature-row">
                    <span className="kl-rank">{calculatorResults.indexOf(r) + 1}</span>
                    <div className="kl-name">
                      <strong className={r[0] === 'alpenrad.de' ? 'kl-own' : undefined}>{r[0]}</strong>
                      <div className="sub">{r[1]}</div>
                    </div>
                  </div>
                ),
              },
              {
                id: 'strength',
                title: t('klStrength'),
                mobile: true,
                display: (r) => <Score value={r[2]} strength />,
              },
            ]}
            empty={null}
          />
          <div className="kl-footer sub">{t('klStrengthInfo')}</div>
        </>
      ) : (
        <div className="kl-empty">
          <p>{t('klResultsIntro')}</p>
          <Button variant="primary" onClick={() => show(true)}>
            {t('klResultsAction')}
          </Button>
        </div>
      )}
    </Panel>
  )
}
export function SearchResults({ data }: { data: Pick<Detail, 'results'> }) {
  const { site, t } = usePage()
  const [needle, set] = useState('')
  const [kind, pick] = useState<'all' | 'organic' | 'other'>('all')
  const result = data.results
  if (!result)
    return (
      <Panel className="kl-results" title={t('kwSerp')}>
        <div className="kl-empty sub">{t('klResultEmpty')}</div>
      </Panel>
    )
  const all = result.value.results
  const filter = needle.trim().toLowerCase()
  const rows = all.filter(
    (r) =>
      (kind === 'all' || (kind === 'organic') === (r.organic !== null)) &&
      (!filter || r.url.toLowerCase().includes(filter) || r.title?.toLowerCase().includes(filter)),
  )
  const hasExtras = all.some((r) => r.organic === null)
  function download() {
    exportRows('search-results', [
      ['absolute', 'organic', 'url', 'title'],
      ...rows.map((r) => [r.absolute, r.organic, r.url, r.title]),
    ])
  }
  return (
    <Panel
      className="kl-results"
      title={t('kwSerp')}
      tools={
        <div className="actions">
          <Badge>{t(readingLabel(result.source))}</Badge>
          {rows.length > 0 && (
            <Button icon="download" onClick={download}>
              {t('klExport')}
            </Button>
          )}
        </div>
      }
    >
      <div className="kl-tools">
        <Field
          label={t('klResultSearch')}
          value={needle}
          change={set}
          maxLength={300}
          autoComplete="off"
        />
        {hasExtras && (
          <Segments
            label={t('klRankType')}
            value={kind}
            change={pick}
            options={[
              { value: 'all', label: t('klRankAll') },
              { value: 'organic', label: t('kwOrganic') },
              { value: 'other', label: t('klElements') },
            ]}
          />
        )}
        <span className="sub">{t('klResultCount', { depth: result.value.depth })}</span>
      </div>
      <FeatureValues features={result.value.features} />
      <DataTable<Result>
        rows={rows}
        identify={(r) => String(r.absolute)}
        caption={t('kwSerp')}
        columns={[
          {
            id: 'url',
            title: t('klResultPage'),
            mobile: true,
            display: (r) => {
              const host = new URL(r.url).hostname
              const own = host === site.domain || host.endsWith('.' + site.domain)
              return (
                <div className="kl-name">
                  <div className="feature-row">
                    {r.title && <strong>{r.title}</strong>}
                    {own && <Badge tone="teal">{site.domain}</Badge>}
                  </div>
                  <div className={r.title ? 'sub' : undefined}>{r.url}</div>
                </div>
              )
            },
          },
          {
            id: 'organic',
            title: t('kwOrganic'),
            mobile: true,
            numeric: true,
            display: (r) => r.organic ?? '–',
          },
          { id: 'abs', title: t('kwAbs'), mobile: true, numeric: true, display: (r) => r.absolute },
        ]}
        empty={
          <div className="kl-empty">
            <p>{t('kwNoResults')}</p>
            <Button
              onClick={() => {
                set('')
                pick('all')
              }}
            >
              {t('kwReset')}
            </Button>
          </div>
        }
      />
    </Panel>
  )
}
