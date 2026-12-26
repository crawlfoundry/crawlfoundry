import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { Button, Panel } from '@crawlfoundry/ui'
import { useId, useState } from 'react'
import { useInsights } from './audit-state.tsx'
import { Suggestions, sameEndpoint } from './content-links.tsx'
import { linkTitle } from '@crawlfoundry/contracts/content-signals'
import { usePage } from './context.ts'

type Context = { page: PageInsight; summary: AuditSummary }

// A measured HTML subpage without other referring pages, with only one, or
// without a link from the main content of another page.
export function needsSources({ path, status, facts, graph }: PageInsight) {
  return (
    !!facts &&
    !!graph &&
    path !== '/' &&
    graph.depth !== 0 &&
    status !== null &&
    status >= 200 &&
    status < 300 &&
    (graph.sources <= 1 || graph.contentSources === 0)
  )
}

// A limited or older run may miss pages that already link here.
function missingBasis(page: PageInsight, summary: AuditSummary, latest: boolean) {
  if (summary.coverage !== 'complete' || summary.interrupted || summary.crawlLimits)
    return 'auSourcesPartial' as const
  if (!latest) return 'auSourcesOutdated' as const
  if (!linkTitle(page)) return 'auSourcesNoTitle' as const
  return null
}

// Suggest only once every referring page of this run fits into one window
// and agrees with the counted sources. The inventory loads afterwards.
function SourceList({ page, summary }: Context) {
  const { t, site, openSite } = usePage()
  const { auditId } = summary
  const listing = useInsights(auditId, { part: 'links', focus: page.urlId, side: 'in' })
  const links = listing.data
  if (!links) return listing.status
  const linked = new Set(links.rows.map((row) => row.source.urlId))
  const others = [...linked].filter((urlId) => urlId !== page.urlId).length
  if (
    !sameEndpoint(links, page, true) ||
    links.total !== links.rows.length ||
    links.rows.some((row) => row.status === null) ||
    others !== page.graph?.sources
  )
    return <p className="audit-foot sub">{t('auSourcesIncomplete')}</p>
  return (
    <Suggestions
      page={page}
      summary={summary}
      incoming
      linked={linked}
      open={(candidate) =>
        openSite(site, '/audit', { ansicht: 'urls', report: auditId, url: candidate.urlId })
      }
    />
  )
}

export function SourceOpportunities({ page, summary }: Context) {
  const { t, site, openSite } = usePage()
  const [open, setOpen] = useState(false)
  const region = useId()
  const latest = site.latest?.auditId
  const missing = missingBasis(page, summary, latest === summary.auditId)
  return (
    <Panel
      title={t('auSourcesTitle')}
      tools={
        missing ? null : (
          <Button aria-expanded={open} aria-controls={region} onClick={() => setOpen(!open)}>
            {t(open ? 'auSourcesHide' : 'auSourcesShow')}
          </Button>
        )
      }
    >
      <p className="audit-body sub">{t('auSourcesIntro')}</p>
      {missing ? (
        <>
          <p className="audit-foot sub">{t(missing)}</p>
          {missing === 'auSourcesOutdated' && latest && page.path.length <= 64 && (
            <Button
              variant="link"
              onClick={() =>
                openSite(site, '/audit', { ansicht: 'urls', report: latest, term: page.path })
              }
            >
              {t('auSourcesLatest')}
            </Button>
          )}
        </>
      ) : (
        <div id={region}>{open && <SourceList page={page} summary={summary} />}</div>
      )}
    </Panel>
  )
}
