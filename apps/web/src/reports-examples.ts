import type { Report } from '@crawlfoundry/contracts/documents'
import type { ReportSectionPart } from '@crawlfoundry/contracts/shared-reports'
import { exampleGoogle, exampleTraffic } from './analytics-examples.ts'
import { formatDay, metricValue, metrics } from './analytics-labels.ts'
import { measuredPeriod } from './reports-period.ts'
import { translator, type Locale, type Label } from './messages.ts'

// The first four entries are the visible rows in the UI reference. All examples
// stay on the separate Alpenrad reading route, without a document ID or save action.
export const examples = [
  { id: 'example-november', title: 'rpNovember', agent: true, period: 'rpNovemberPeriod' },
  { id: 'example-audit', title: 'rpAuditExample', agent: false, period: 'rpAuditPeriod' },
  { id: 'example-comparison', title: 'rpRivalExample', agent: false, period: 'rpQuarterPeriod' },
  { id: 'example-october', title: 'rpOctober', agent: true, period: 'rpOctoberPeriod' },
  { id: 'example-rankings', title: 'rpRankingExample', agent: false, period: 'rpDecemberPeriod' },
  { id: 'example-visibility', title: 'visibility', agent: false, period: 'rpDecemberPeriod' },
  { id: 'example-traffic', title: 'rpTrafficExample', agent: true, period: 'msRecent' },
] as const
export type Example = (typeof examples)[number]

export function exampleReport(example: Example, language: Locale): Report {
  const t = translator(language)
  const date = '2026-12-06'
  const source = t('msExampleSite')
  const base: Report = {
    kind: 'report',
    language,
    layout: 'letter',
    period: { from: date, to: date },
    intro: t('rpExampleIntro'),
    sections: [],
  }
  const section = (part: ReportSectionPart, heading: Label, text: Label, values: [Label, number][]) => ({
    part,
    heading: t(heading),
    text: t(text),
    source,
    date,
    metrics: values.map(([key, value]) => ({ label: t(key), value: value.toLocaleString(language) })),
  })
  switch (example.id) {
    case 'example-comparison':
      return {
        ...base,
        layout: 'ledger',
        draft: true,
        period: { from: '2026-10-01', to: date },
        sections: [
          section('competition', 'competition', 'rpSampleRival', [
            ['dmShared', 212],
            ['dmBehind', 38],
          ]),
        ],
      }
    case 'example-audit':
      return {
        ...base,
        layout: 'cards',
        sections: [
          section('audit', 'audit', 'rpSampleAudit', [
            ['pages', 1284],
            ['errors', 3],
            ['warnings', 11],
          ]),
        ],
      }
    case 'example-rankings':
      return {
        ...base,
        layout: 'cards',
        sections: [
          section('rankings', 'rankings', 'rpSampleRankings', [
            ['kwTracked', 318],
            ['kwTopTen', 142],
          ]),
        ],
      }
    case 'example-visibility':
      return {
        ...base,
        sections: [
          section('visibility', 'visibility', 'rpSampleVisibility', [
            ['aiPrompts', 24],
            ['visMentions', 9],
          ]),
        ],
      }
    case 'example-traffic': {
      const { current, previous } = exampleTraffic
      return {
        ...base,
        period: current.period,
        layout: 'ledger',
        sections: [
          {
            part: 'visitors',
            heading: t('monitoring'),
            source,
            date: current.period.to,
            text: t('rpTrafficNext'),
            metrics: (['visitors', 'views', 'visits', 'duration'] as const).map((key) => ({
              label: t(metrics[key]),
              value: metricValue(key, current.values[key], language, t),
              previous: metricValue(key, previous?.values[key], language, t),
            })),
          },
        ],
      }
    }
    case 'example-october':
    case 'example-november': {
      const october = example.id === 'example-october'
      const period = october
        ? { from: '2026-10-01', to: '2026-10-31' }
        : { from: '2026-11-01', to: '2026-11-30' }
      const available = october ? { ...period, from: '2026-10-19' } : period
      const sections: Report['sections'] = []
      for (const snapshot of [exampleTraffic, exampleGoogle]) {
        const measurement = measuredPeriod(snapshot, available)
        if (!measurement) continue
        const traffic = snapshot.kind === 'traffic'
        const keys = traffic
          ? (['views', 'visits'] as const)
          : (['clicks', 'impressions', 'ctr'] as const)
        sections.push({
          part: traffic ? 'visitors' : 'search',
          heading: t(traffic ? 'monitoring' : 'googleSearch'),
          source,
          date: available.to,
          text: t(traffic ? 'rpTrafficNext' : 'rpSearchNext'),
          metrics: keys.map((key) => ({
            label: t(metrics[key]),
            value: metricValue(key, measurement.values[key], language, t),
          })),
        })
      }
      return {
        ...base,
        period,
        sections,
        intro: october
          ? t('rpSampleOctober', { date: formatDay(available.from, language) })
          : base.intro,
      }
    }
  }
}
