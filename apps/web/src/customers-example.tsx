import { PeriodHeader } from './period-header.tsx'
import { periodName } from './dashboard-periods.tsx'
import { useState } from 'react'
import { Button, Heading, Segments, Select } from '@crawlfoundry/ui'
import {
  sampleBoard,
  sampleLine,
  samplePeriods,
  scales,
  type SamplePeriod,
} from './dashboard-examples.ts'
import type { Source } from './dashboard-data.ts'
import type { OrganizationPage } from './organization-context.ts'
import { SiteOverview, Views } from './customers-sites.tsx'
import { measurement, type SiteRow, type MetricSource } from './customers-data.ts'

// Additional columns of the self-contained preview in docs/ui-preview.html.
const details: Record<
  string,
  [group: string, visits: number | null, impressions: number | null, position: number | null]
> = {
  'alpenrad.de': ['Alpenrad GmbH', 27310, 9.1, 0.8],
  'lastenrad-muenchen.de': ['Alpenrad GmbH', 2240, 31.4, 2.9],
  'alpenrad-werkstatt.de': ['Alpenrad GmbH', null, null, null],
  'zweirad-sommer.de': ['Zweirad Sommer KG', 6480, -6.3, -2.4],
  'sommer-ebikes.de': ['Zweirad Sommer KG', null, null, null],
  'radhaus-lindner.de': ['Radhaus Lindner', 2590, 1.8, -0.6],
  'velo-kontor.de': ['Velo Kontor Hamburg', 17820, 4, 0.3],
  'bergzeit-touren.at': ['Bergzeit Touren', 4010, 15.2, 1.1],
  'kettenwerk-digital.de': ['Kettenwerk Digital', null, null, null],
  'tretlager-shop.de': ['Kettenwerk Digital', 19329, 4, 0.8],
  'radkultur.at': ['Kettenwerk Digital', 3399, 4, 0.8],
  'velohaus.de': ['Kettenwerk Digital', 7680, 4, 0.8],
  'bikecamp.ch': ['Kettenwerk Digital', null, 4, 0.8],
  'tourenpost.de': ['Kettenwerk Digital', 16242, 4, 0.8],
  'rollwerk.de': ['Kettenwerk Digital', 20523, null, null],
}

// Only the preview represents trends as weighted changes, without previous reports.
const trendScale = { 7: 1.5, 30: 1, 60: 0.9, 90: 0.85, 180: 0.75, 365: 0.6, 480: 0.5 }
function summary(rows: SiteRow[], source: MetricSource) {
  const result = measurement(rows, source)
  function trend(field: 0 | 1 | 3) {
    let total = 0,
      weighted = 0
    for (const row of rows) {
      const value = row[source]
      const weight = value?.values[field === 1 ? 1 : 0]
      const change =
        field === 0 ? value?.change : field === 1 ? row.example?.impressions : row.example?.position
      if (weight && change != null) {
        total += weight
        weighted += weight * change
      }
    }
    return total ? weighted / total : null
  }
  result.changes[0] = trend(0)
  if (source === 'g') {
    result.changes[1] = trend(1)
    result.changes[3] = trend(3)
    const positions = rows.flatMap((row) => row.g?.values[3] ?? [])
    result.values[3] = positions.length ? positions.reduce((a, b) => a + b) / positions.length : null
  }
  return result
}

export function Example({ page, leave }: { page: OrganizationPage; leave: () => void }) {
  const { t } = page
  const [period, setPeriod] = useState<SamplePeriod>(30)
  const [own, setOwn] = useState(false)
  const [cards, setCards] = useState(false)
  const [source, select] = useState<Source>('b')
  const rows = sampleBoard(period, t)
    .rows.filter((row) => row.org === '0' && (!own || row.mine))
    .map((row): SiteRow => {
      const { counts } = row
      const [group, visits, impressions, position] = details[row.domain] ?? [
        row.organization,
        null,
        null,
        null,
      ]
      const scale = (value: number | null) => (value === null ? null : value * trendScale[period])
      const example = {
        group,
        impressions: scale(impressions),
        position: scale(position),
        line: (source: MetricSource, index: number) =>
          sampleLine(row.index + index + 3, row[source]?.change ?? 0),
      }
      for (const report of [row.b, row.g]) if (report) report.change = scale(report.change)
      return {
        ...row,
        example,
        customer: null,
        visits: visits === null ? null : Math.round(visits * scales[period]),
        partial: false,
        jobs: {
          active: counts.running ?? 0,
          attention: (counts.blocked ?? 0) + (counts.review ?? 0),
          done: counts.completed ?? 0,
          limited: false,
        },
      }
    })
  return (
    <section className="stack cu-root" aria-label={t('dbExamples')}>
      <Heading
        title={rows[0]?.organization ?? ''}
        subtitle={t('cuGroup', { count: rows.length }) + ' · ' + periodName(t, period)}
        actions={
          <>
            <span className="db-example">{t('dbExamples')}</span>
            <Button onClick={leave}>{t('dbReturn')}</Button>
          </>
        }
      />
      <div className="cu-toolbar">
        <PeriodHeader>
          {' '}
          <Select
            label={t('dbRange')}
            value={String(period)}
            options={samplePeriods.map((n) => ({
              value: String(n),
              label: periodName(t, n),
            }))}
            change={(value) => setPeriod(samplePeriods.find((n) => String(n) === value) ?? 30)}
          />
        </PeriodHeader>
        <Segments
          label={t('dbOwner')}
          value={own ? 'mine' : 'all'}
          options={[
            { value: 'all', label: t('cuEvery') },
            { value: 'mine', label: t('cuOwn') },
          ]}
          change={(value) => setOwn(value === 'mine')}
        />
        <Views page={page} cards={cards} choose={setCards} />
      </div>
      <SiteOverview
        board={{
          page,
          source,
          example: { b: summary(rows, 'b'), g: summary(rows, 'g') },
          visits: false,
        }}
        rows={rows}
        cards={cards}
        select={select}
      />
    </section>
  )
}
