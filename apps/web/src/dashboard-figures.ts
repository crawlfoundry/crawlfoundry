import type { ServiceRow, WebsiteState } from '@crawlfoundry/contracts/orders'
import { services, type Service } from './dashboard-services.ts'

type JobState = WebsiteState['state']
export type OpenJob = { state: JobState; count: number }
export type Gap = 'loading' | 'unmeasured' | 'off' | 'noRight' | 'empty' | 'failed'
export type Figure = { value: number; previous: number | null; partial?: boolean } | { missing: Gap }
export type Pick = 'attention' | 'underway'

// What needs a person comes before what goes on by itself.
const urgency: readonly JobState[] = ['failed', 'unresolved', 'partial', 'running', 'queued']
const moves = (state: JobState) => state === 'running' || state === 'queued'

const moduleOf = {
  rankings: 'keywords',
  content: 'content',
  visibility: 'visibility',
  backlinks: 'backlinks',
  reports: 'reports',
} as const satisfies Record<Exclude<Service, 'audit'>, string>

export function figureOf(
  site: { workspaceId: string; modules?: readonly string[] | undefined } | undefined,
  service: Service,
  items?: ReadonlyMap<string, ServiceRow>,
): Figure {
  if (!site) return { missing: 'off' }
  const figure = items?.get(site.workspaceId)?.services[service]
  if (figure && 'missing' in figure && figure.missing === 'no_right') return { missing: 'noRight' }
  if (service !== 'audit' && !site.modules?.includes(moduleOf[service])) return { missing: 'off' }
  if (!figure) return { missing: items ? 'failed' : 'loading' }
  if ('value' in figure)
    return { value: figure.value, previous: figure.previous, ...(figure.partial && { partial: true }) }
  if (figure.missing === 'module_off') return { missing: 'off' }
  if (figure.missing === 'not_measured') return { missing: 'unmeasured' }
  return { missing: figure.missing === 'failed' ? 'failed' : 'empty' }
}

export type SiteJobs = ReadonlyMap<string, Partial<Record<Service, OpenJob[]>>>
// Checks without a website belong to no row, agents have a card of their own.
export function siteJobs(
  states: readonly WebsiteState[],
  sites?: ReadonlyMap<string, string>,
): SiteJobs {
  const jobs = new Map<string, Partial<Record<Service, OpenJob[]>>>()
  for (const { workspaceId, organizationId, service, state, count } of states) {
    const own = services.find((name) => name === service)
    if (!workspaceId || !own || !count) continue
    if (sites && sites.get(workspaceId) !== organizationId) continue
    const row = jobs.get(workspaceId) ?? {}
    const list = [...(row[own] ?? []), { state, count }]
    row[own] = list.sort((a, b) => urgency.indexOf(a.state) - urgency.indexOf(b.state))
    jobs.set(workspaceId, row)
  }
  return jobs
}

export const pickOf = (status: string | undefined): Pick | undefined =>
  status === 'attention' || status === 'underway' ? status : undefined
// Before the jobs are known every website stays in the list.
export function pickRows<T extends { id: string }>(
  rows: T[],
  jobs: SiteJobs | undefined,
  pick: Pick | undefined,
) {
  if (!pick || !jobs) return rows
  return rows.filter((row) =>
    Object.values(jobs.get(row.id) ?? {})
      .flat()
      .some(({ state }) => moves(state) === (pick === 'underway')),
  )
}

export function jobTotals(jobs: SiteJobs, ids: readonly string[]) {
  const total = { running: 0, queued: 0, open: 0, failed: 0 }
  for (const id of ids)
    for (const { state, count } of Object.values(jobs.get(id) ?? {}).flat())
      total[state === 'unresolved' || state === 'partial' ? 'open' : state] += count
  return total
}
