import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { periodWindow } from '@crawlfoundry/contracts/monitoring'
import type { Provider, UpdateRequest } from '@crawlfoundry/contracts/sources'
import { useEffect, useState } from 'react'
import { workspaceApi } from './api.ts'
import type { Page } from './context.ts'

export type Renewal = {
  site: WorkspaceOverview
  request: UpdateRequest
  provider: Provider
  // The last day of the source's own report.
  to: string | undefined
}

// Every connected source report this viewer may fetch again.
export function connections(sites: WorkspaceOverview[], source?: 'b' | 'g') {
  const results: Renewal[] = []
  for (const site of sites) {
    for (const feature of ['monitoring', 'googleSearch'] as const) {
      const traffic = feature === 'monitoring'
      if ((source && source !== (traffic ? 'b' : 'g')) || !site.modules?.includes(feature)) continue
      const data = traffic ? site.indicators?.traffic : site.indicators?.search
      if (
        !data?.management?.permitted ||
        data.management.restored ||
        !data.history?.canRefresh ||
        !data.fetchedAt
      )
        continue
      results.push({
        site,
        provider: data.management.provider,
        request: { feature, key: data.history.key, fetchedAt: data.fetchedAt },
        to: data.current?.period.to,
      })
    }
  }
  return results
}

// A source report is due once it does not end on the current window end, yesterday.
// That is the case every morning and for reports saved under a former end day.
export function dueRenewals(sites: WorkspaceOverview[], now: number) {
  const { to } = periodWindow(30, now).current
  return connections(sites).flatMap((row) =>
    row.to && row.to < to ? [{ ...row, mark: mark(row, to) }] : [],
  )
}
// Bound to the report's own end day, not to its retrieval: a fetch that brings no
// newer day is not asked for again.
const mark = ({ site, request, to: last }: Renewal, to: string) =>
  [site.workspaceId, site.accessRevision, request.feature, last, to].join('/')

// One automatic fetch per report end, day and visit. The server bounds the rest:
// within its cooldown it answers without asking the provider.
const attempted = new Set<string>()
let chain: Promise<void> = Promise.resolve()

// Fetches every due source report on its own, on the dashboard, the organization page
// and the website overview alike. The stored figures stay visible meanwhile and the
// longer steps follow through the period loads once the report has its new end.
export function useSourceRenewal(
  page: Pick<Page, 'generation' | 'data' | 'feed'>,
  sites: WorkspaceOverview[],
) {
  const [, tick] = useState(0)
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  // The window end moves on at midnight UTC, also on a page that stays open.
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 600000)
    return () => clearInterval(timer)
  }, [])
  const key = (row: { mark: string }) => page.generation + '/' + row.mark
  const pending = dueRenewals(sites, Date.now()).filter((row) => !attempted.has(key(row)))
  const signature = pending.map((row) => row.mark).join()
  useEffect(() => {
    // Two parts of one page may ask for the same report in the same moment.
    const due = pending.filter((row) => !attempted.has(key(row)))
    if (!due.length) return
    const session = page.data.identity.session
    for (const row of due) attempted.add(key(row))
    const ids = due.map(({ site, request }) => site.workspaceId + '/' + request.feature)
    setBusy((list) => new Set([...list, ...ids]))
    // A started fetch runs to its end, also when the page is left: it is one bounded
    // request per report, and cutting it short would only ask for it again.
    const signal = new AbortController().signal
    chain = chain.then(async () => {
      for (const [i, { site, request }] of due.entries()) {
        await workspaceApi(session, site)
          .updateSource(request, signal)
          .catch(() => undefined)
        setBusy((list) => new Set([...list].filter((id) => id !== ids[i])))
      }
      page.feed.refresh()
    })
  }, [signature, page.generation])
  return (site: string, source: 'b' | 'g') =>
    busy.has(site + '/' + (source === 'b' ? 'monitoring' : 'googleSearch'))
}
