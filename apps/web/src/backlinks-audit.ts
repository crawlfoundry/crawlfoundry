import type { AuditSummary, WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { PublicHttpsOrigin } from '@crawlfoundry/contracts/fetch'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import type { Backlink } from './backlinks-data.ts'

export function auditSource({
  latest,
  workspaceId,
  domain,
  origin,
}: Pick<WorkspaceOverview, 'latest' | 'workspaceId' | 'domain' | 'origin'>) {
  if (latest?.source !== 'http' || latest.workspaceId !== workspaceId || latest.domain !== domain) return
  if (latest.publicHttps) {
    const approved = PublicHttpsOrigin.safeParse('https://' + domain)
    if (!approved.success || (origin && origin !== approved.data)) return
    return { summary: latest, origin: approved.data }
  }
  if (!origin || !['https://' + domain, 'http://' + domain].includes(origin)) return
  return { summary: latest, origin }
}

type Observation = Pick<PageInsight, 'urlId' | 'path' | 'status'>
export type LinkAudit = { summary: AuditSummary; targets: Map<string, Observation> }

// Keep scheme, host, case and trailing slash. Never transfer an HTTP result to
// an alias or to a URL absent from the authorised inventory.
export function linkAudit(
  source: { summary: AuditSummary; origin: string },
  pages: Observation[],
): LinkAudit {
  const targets = new Map<string, Observation>()
  for (const page of pages) {
    if (page.status !== null) targets.set(source.origin + page.path, page)
  }
  return { summary: source.summary, targets }
}

export const auditStates = ['broken', 'error', 'ok', 'redirect', 'unmeasured'] as const
export type AuditState = (typeof auditStates)[number]

export function targetState(audit: LinkAudit, url: string): AuditState {
  return httpState(audit.targets.get(url)?.status)
}

export function httpState(status: number | null | undefined): AuditState {
  // Informational responses alone do not establish the final target status.
  if (status == null || status < 200) return 'unmeasured'
  if (status === 404 || status === 410) return 'broken'
  if (status >= 400) return 'error'
  return status >= 300 ? 'redirect' : 'ok'
}

export function auditCoverage(rows: Backlink[], audit?: LinkAudit) {
  const active = rows.filter((row) => !row.lost)
  // A market observation belongs to an individual link. Two references to the
  // same URL can have different observations, or one may be missing.
  const states = audit
    ? [...new Set(active.map((row) => row.to))].map((url) => targetState(audit, url))
    : active.map((row) => httpState(row.imported?.status))
  const counts = { broken: 0, error: 0, ok: 0, redirect: 0, unmeasured: 0 }
  for (const state of states) counts[state]++
  return { counts, total: states.length, measured: states.length - counts.unmeasured }
}

// Inspect all active links to the exact URL before suggesting a repair. In
// imports a second source can report a different status for the same target.
export function affectedTargets(rows: Backlink[], audit?: LinkAudit) {
  const grouped = Map.groupBy(
    rows.filter((row) => !row.lost),
    (row) => row.to,
  )
  return [...grouped]
    .flatMap(([url, links]) => {
      const broken = links.filter(
        (row) => (audit ? targetState(audit, url) : httpState(row.imported?.status)) === 'broken',
      )
      if (!broken.length) return []
      const mixed =
        !audit &&
        links.some((row) => {
          const state = httpState(row.imported?.status)
          return state !== 'broken' && state !== 'unmeasured'
        })
      return [
        {
          url,
          affected: broken.length,
          total: links.length,
          sources: new Set(broken.map((row) => row.from)).size,
          mixed,
        },
      ]
    })
    .sort((a, b) => b.sources - a.sources || b.affected - a.affected || a.url.localeCompare(b.url))
}
