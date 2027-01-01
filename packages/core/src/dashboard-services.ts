import { z } from 'zod'
import { searchIndex } from '@crawlfoundry/contracts/content-signals'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { ServiceRow, type WebsiteState } from '@crawlfoundry/contracts/orders'
import { Connection } from '@crawlfoundry/contracts/sources'
import { auditInsights, auditStats, content, domainProfile, type Scope } from '@crawlfoundry/database'
import { activeDecision, describe, inventoryPages, needsCare, searchSnapshot } from './content.ts'
import { newest, sort, today, totalsOf } from './backlinks-analysis.ts'
import { topTen } from './rankings.ts'
import { mentionShare } from './visibility-figures.ts'

const n = z.int().nonnegative()
const Facts = z.strictObject({
  audit: z.unknown().transform(auditStats.runStates),
  enabled: z.array(z.string()),
  allowed: z.array(z.string()),
  rankings: z.object({ at: n.nullable(), pos1: n, pos2_3: n, pos4_10: n }).optional(),
  visibility: z.object({ at: n, answers: n.positive(), mentioned: n, partial: z.boolean() }).nullish(),
  content: z
    .object({
      at: n,
      origin: z.string().nullable(),
      pages: z.array(content.Page),
      metrics: auditInsights.metricsSchema.nullable(),
      source: Connection.nullable(),
      decisions: z.array(z.object({ path: z.string(), until: z.string().nullable() })),
    })
    .nullish(),
  backlinks: z.array(domainProfile.Document.extend({ kind: z.literal('linkReport') })).optional(),
  reports: z.object({ value: n, asOf: n.nullable() }).optional(),
})
type Facts = z.infer<typeof Facts>
type Figure = ServiceRow['services']['content']
const absent = { missing: 'not_measured' } as const
const empty = { missing: 'empty' } as const
const measured = (value: number, asOf: number | null, partial = false): Figure => ({
  value,
  asOf,
  previous: null,
  ...(partial && { partial }),
})

function care(domain: string, input: NonNullable<Facts['content']>) {
  const found = searchSnapshot(input.source)
  const report = 'report' in found ? found.report : null
  const search = searchIndex(report, domain, 'report' in found && found.stale, input.origin)
  const pages = inventoryPages(input.pages, input.metrics, input.origin ?? 'https://' + domain)
  const left = new Set(input.decisions.filter((d) => activeDecision(d.until)).map((d) => d.path))
  const undecided = new Map<string, content.Decision>()
  const open = pages.filter(
    (page) => !left.has(page.path) && needsCare(describe({ search }, page, undecided)),
  )
  return measured(open.length, Math.max(input.at, 'report' in found ? found.fetchedAt : 0))
}

function domains(domain: string, input: NonNullable<Facts['backlinks']>) {
  const rows = input.map((row) => ({ ...row, body: domainProfile.named(row.body) }))
  const reports = sort(rows, marketDomain(domain)).reports
  const saved = newest(reports.linkTotals, today())
  const latest = totalsOf(saved)
  return latest?.domains == null
    ? empty
    : measured(latest.domains, Date.parse(latest.date), saved?.partial)
}

export function serviceRow(
  scope: Scope,
  raw: unknown,
  cost: number | null,
  states: WebsiteState[],
): ServiceRow {
  const facts = Facts.parse(raw)
  const { rankings, visibility, content, backlinks, reports } = facts
  const [latest, previous] = facts.audit
  const gap = (name: keyof ServiceRow['services']): Figure => {
    const feature = name === 'rankings' ? 'keywords' : name
    if (!facts.enabled.includes(feature) || !facts.allowed.includes(feature))
      return { missing: 'module_off' }
    return name in facts ? empty : { missing: 'no_right' }
  }
  const row = ServiceRow.parse({
    workspaceId: scope.site,
    services: {
      audit:
        latest?.health == null
          ? absent
          : {
              value: latest.health,
              previous: previous?.health ?? null,
              asOf: latest.checkedAt,
              ...(latest.coverage === 'partial' && { partial: true }),
            },
      rankings: rankings?.at == null ? gap('rankings') : measured(topTen(rankings), rankings.at),
      visibility: visibility
        ? measured(mentionShare(visibility), visibility.at, visibility.partial)
        : gap('visibility'),
      content: content?.pages.length ? care(scope.domain, content) : gap('content'),
      backlinks: backlinks ? domains(scope.domain, backlinks) : gap('backlinks'),
      reports: reports ? measured(reports.value, reports.asOf) : gap('reports'),
    },
    ...(cost !== null && { agents: { costCents: cost } }),
  })
  for (const { service, state } of states) {
    if (service === 'agents' || state !== 'failed') continue
    const figure = row.services[service]
    if ('missing' in figure && (figure.missing === 'empty' || figure.missing === 'not_measured'))
      row.services[service] = { missing: 'failed' }
  }
  return row
}
