import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Report } from '@crawlfoundry/contracts/documents'
import type { VitalDetail, Vitals } from '@crawlfoundry/contracts/monitoring'
import { SourceState } from '@crawlfoundry/contracts/sources'
import { reportParts, reportSections } from '@crawlfoundry/contracts/shared-reports'

const workspaceId = WorkspaceId.parse(randomUUID())
const domain = 'garden.example'
const period = { from: '2026-03-01', to: '2026-03-30' }
const readAt = Date.parse('2026-03-30T12:23:00Z')
const detail = (count: number | null): VitalDetail => ({ count, daily: null, devices: null })
const vitals: Vitals = {
  lcp: 1320,
  inp: 170,
  cls: 0,
  fcp: 930,
  ttfb: 425,
  count: 18,
  details: {
    lcp: {
      count: 2,
      devices: [{ device: 'desktop', count: 1, p75: 758 }],
      daily: [{ date: period.from, p75: 1548 }],
    },
    inp: detail(null),
    cls: detail(1),
    fcp: detail(3),
    ttfb: detail(18),
  },
}

function exported(values: Vitals, language: 'de' | 'en') {
  const monitoring = SourceState.parse({
    workspaceId,
    feature: 'monitoring',
    canManage: true,
    providers: ['tracking'],
    install: null,
    source: {
      id: randomUUID(),
      provider: 'tracking',
      target: 'private-target',
      label: 'private-label',
      restored: false,
      createdAt: readAt,
      attemptedAt: readAt,
      fetchedAt: readAt,
      receivedAt: null,
      loading: false,
      failure: null,
      snapshot: {
        kind: 'traffic',
        measuredThrough: readAt,
        current: {
          period,
          values: { visitors: 4, views: 7, visits: 6, duration: 10, bounce: 50 },
          days: [],
        },
        previous: null,
        groups: { page: [{ name: '/private-page', value: 7, before: null, share: 100 }] },
        groupMetric: 'views',
        live: null,
        vitals: values,
      },
    },
  })
  const parts = reportParts(
    { workspaceId, domain, latest: null, modules: ['monitoring'] },
    { monitoring, readAt },
    language,
    'Tracking',
  )
  const report = Report.parse({
    kind: 'report',
    language,
    period,
    intro: domain,
    sections: reportSections(parts, period, language),
  })
  assert.doesNotMatch(JSON.stringify(report), /private-|desktop|758|1548|undefined|null|NaN/)
  return report.sections.find((section) => section.heading === 'Core Web Vitals')
}

await test('reports use the real sample size of each metric and only export full-site percentiles', () => {
  const section = exported(vitals, 'de')
  assert.deepEqual(section?.metrics, [
    { label: 'Laden · LCP · 2 Messungen', value: '1,32 s' },
    { label: 'Reaktion · INP · Anzahl unbekannt', value: '170 ms' },
    { label: 'Stabilität · CLS · 1 Messung', value: '0' },
    { label: 'Erster sichtbarer Inhalt · FCP · 3 Messungen', value: '0,93 s' },
    { label: 'Erstes Byte · TTFB · 18 Messungen', value: '425 ms' },
  ])
  assert.match(section?.text ?? '', /75\. Perzentil/)
  assert.doesNotMatch(section?.text ?? '', /18 Messungen|drei von vier/)
  const en = exported(vitals, 'en')
  assert.equal(en?.metrics?.[0]?.value, '1.32 s')
  assert.equal(en?.metrics?.[2]?.label, 'Stability · CLS · 1 measurement')
  assert.equal(en?.metrics?.[4]?.label, 'First byte · TTFB · 18 measurements')
})

await test('no sample is inferred from old maxima, missing percentiles or a zero sample', () => {
  const legacy = exported({ lcp: 1340, inp: null, cls: null, count: 19 }, 'en')
  assert.deepEqual(legacy?.metrics, [{ label: 'Loading · LCP · Sample size unknown', value: '1.34 s' }])
  assert.doesNotMatch(legacy?.text ?? '', /19 measurements|FCP|TTFB/)
  assert.ok(vitals.details)
  assert.equal(
    exported(
      {
        ...vitals,
        lcp: null,
        inp: null,
        fcp: null,
        ttfb: null,
        details: { ...vitals.details, cls: detail(0) },
      },
      'de',
    ),
    undefined,
  )
})
