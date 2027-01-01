import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { dashboardSpans, dashboardStart } from '@crawlfoundry/contracts/monitoring'
import type { PeriodRequest } from '@crawlfoundry/contracts/sources'
import type { Period, Source } from './dashboard-data.ts'

type Metric = Exclude<Source, 'a'>
export type Target = {
  site: WorkspaceOverview
  field: Metric
  request: Omit<PeriodRequest, 'refresh'>
  at: number | undefined
  canRefresh: boolean
  // The report of exactly the chosen step. The others only lend their days.
  exact: boolean
  // Missing, it loads itself like the chosen step.
  needed: boolean
  // The newest day of the source's own report.
  through: string
}
const reportFor = (site: WorkspaceOverview, key: Metric) =>
  site.indicators?.[key === 'g' ? 'search' : 'traffic']

// Per website and source the report of the chosen step and, while that one may be
// missing, the nearest saved longer and shorter steps to show their days meanwhile.
// Against the year before every source also needs its longest report, whose days hold that year.
export function targetsFor(sites: WorkspaceOverview[], period: Period, year = false) {
  const span = dashboardSpans.find((n) => String(n) === period)
  if (!span) return []
  const targets: Target[] = []
  for (const site of sites)
    for (const field of ['b', 'g'] as const) {
      const report = reportFor(site, field)
      const feature = field === 'b' ? 'monitoring' : 'googleSearch'
      if (
        !report?.current ||
        !report.history ||
        report.history.previousAccount ||
        !site.modules?.includes(feature) ||
        (!year &&
          Date.parse(report.current.period.from) ===
            dashboardStart(Date.parse(report.current.period.to), span))
      )
        continue
      const { key, saved, canRefresh } = report.history
      const through = report.current.period.to
      const target = (step: typeof span, exact: boolean): Target => ({
        site,
        field,
        request: { feature, key, span: step, ...(exact && year && { compare: 'year' }) },
        canRefresh,
        exact,
        needed: exact,
        through,
        at: saved.find((p) => p.span === step)?.at,
      })
      targets.push(target(span, true))
      const steps = saved.map((p) => p.span).sort((a, b) => a - b)
      const longer = steps.find((step) => step > span)
      const shorter = steps.findLast((step) => step < span)
      for (const step of [longer, shorter]) if (step) targets.push(target(step, false))
      if (year && span !== 480 && !steps.includes(480))
        targets.push({ ...target(480, false), needed: true })
    }
  return targets
}
