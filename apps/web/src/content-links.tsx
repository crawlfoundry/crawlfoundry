import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { Badge, Button, DataTable, Panel } from '@crawlfoundry/ui'
import { useState } from 'react'
import { RequestError } from './api.ts'
import { useExpired, LoadProblem } from './evidence.tsx'
import { useSiteQuery, ResultPanel } from './feature-state.tsx'
import { useInsights, type Insight } from './audit-state.tsx'
import { linkTargets } from '@crawlfoundry/contracts/content-signals'
import { useObservedPages } from './content-source.tsx'
import { usePage } from './context.ts'

type Context = { page: PageInsight; summary: AuditSummary }

// open lets another view (the audit) keep its own navigation for a candidate.
export function Suggestions({
  page,
  summary,
  linked,
  incoming = false,
  open,
}: Context & { linked: Set<string>; incoming?: boolean; open?: (candidate: PageInsight) => void }) {
  const { t, site, openSite } = usePage()
  const directory = useObservedPages(summary)
  if (!directory.pages) return directory.status
  const suggestions = linkTargets(page, directory.pages, linked, incoming)
  return suggestions.length ? (
    <>
      <DataTable
        rows={suggestions}
        identify={(item) => item.candidate.urlId}
        caption={t(incoming ? 'ctSources' : 'ctTargets')}
        empty={null}
        columns={[
          {
            id: 'target',
            title: t(incoming ? 'auSourcePage' : 'auTargetPage'),
            mobile: true,
            display: ({ candidate }) => (
              <Button
                variant="link"
                onClick={() =>
                  open
                    ? open(candidate)
                    : openSite(site, '/content', { report: summary.auditId, url: candidate.urlId })
                }
              >
                <bdi>{candidate.path}</bdi>
              </Button>
            ),
          },
          {
            id: 'anchor',
            title: t('ctAnchor'),
            mobile: true,
            display: ({ anchor }) => <bdi>{anchor}</bdi>,
          },
          {
            id: 'common',
            title: t('ctSharedTerms'),
            display: ({ shared }) => <bdi>{shared.join(' · ')}</bdi>,
          },
        ]}
      />
      <footer className="ct-empty">{t(incoming ? 'ctSourceNote' : 'ctTargetNote')}</footer>
    </>
  ) : (
    <p className="feature-pad">{t(incoming ? 'ctNoSources' : 'ctNoTargets')}</p>
  )
}

type Links = Insight<'links'>

export function sameEndpoint(links: Links, page: PageInsight, incoming: boolean) {
  return (
    links.focus?.urlId === page.urlId &&
    links.focus.path === page.path &&
    links.rows.every((row) => {
      const endpoint = incoming ? row.target : row.source
      return endpoint.urlId === page.urlId && endpoint.path === page.path
    })
  )
}

// Only suggest targets once every outgoing link of this page is accounted for.
// Keep large link windows on demand, separate from the page assessment.
function MoreTargets({ page, summary, links }: Context & { links: Links }) {
  const { client, site, t } = usePage()
  const [load, start] = useState(false)
  const { auditId } = summary
  const query = useSiteQuery(
    ['content-outgoing', auditId, page.urlId],
    async (signal) => {
      if (links.total > 1000) throw new RequestError('too_large')
      const linked = new Set(links.rows.map((row) => row.target.urlId))
      let expiresAt = links.expiresAt
      for (let i = 2; i <= Math.ceil(links.total / 20); i++) {
        const part = await client.insights(
          auditId,
          { part: 'links', focus: page.urlId, side: 'out', page: String(i) },
          signal,
        )
        if (
          part.part !== 'links' ||
          part.workspaceId !== site.workspaceId ||
          part.auditId !== auditId ||
          part.total !== links.total ||
          !sameEndpoint(part, page, false) ||
          part.rows.length !== Math.min(20, links.total - (i - 1) * 20)
        )
          throw new RequestError('not_found')
        expiresAt = Math.min(expiresAt, part.expiresAt)
        for (const row of part.rows) linked.add(row.target.urlId)
      }
      return { linked: [...linked], expiresAt }
    },
    load,
  )
  const expired = useExpired(query.data?.expiresAt ?? Infinity)
  if (expired) return <LoadProblem error={new RequestError('detail_expired')} />
  if (!load)
    return (
      <div className="feature-pad feature-row split">
        <p className="sub">{t('ctPartialLinks', { count: links.total })}</p>
        <Button onClick={() => start(true)}>{t('ctCheckLinks')}</Button>
      </div>
    )
  return (
    <ResultPanel query={query}>
      {({ linked }) => <Suggestions page={page} summary={summary} linked={new Set(linked)} />}
    </ResultPanel>
  )
}

export function InternalLinks({ page, summary }: Context) {
  const { t, site, openSite, search } = usePage()
  const { auditId } = summary
  const side = search.auditSide ?? (page.facts && page.incoming > 0 ? 'out' : 'in')
  const listing = useInsights(auditId, { part: 'links', focus: page.urlId, side })
  const links = listing.data
  const incoming = side === 'in'
  const openAudit = () =>
    openSite(site, '/audit', { ansicht: 'links', report: auditId, url: page.urlId, auditSide: side })
  if (links && !sameEndpoint(links, page, incoming)) return <p>{t('notAvailable')}</p>
  return (
    <>
      <Panel
        title={t('ctInternal')}
        tools={
          <Button icon="audit" onClick={openAudit}>
            {t('ctAllLinks')}
          </Button>
        }
      >
        <div className="toolbar">
          {(['in', 'out'] as const).map((direction) => (
            <Button
              key={direction}
              variant="ghost"
              active={side === direction}
              aria-pressed={side === direction}
              onClick={() =>
                openSite(site, '/content', {
                  ...search,
                  report: auditId,
                  url: page.urlId,
                  auditSide: direction,
                })
              }
            >
              {t(direction === 'in' ? 'auIncoming' : 'auOutgoing')} ·{' '}
              {direction === 'in' ? page.incoming : page.outgoing}
            </Button>
          ))}
          {page.graph && (
            <span className="sub">
              {t('auDepth')} · {page.graph.depth ?? t('auUnreachable')}
            </span>
          )}
        </div>
        {listing.status}
        {links && (
          <>
            <DataTable
              rows={links.rows}
              caption={t('ctInternal')}
              empty={<p className="feature-pad">{t('ctNoLinks')}</p>}
              identify={(row) =>
                JSON.stringify([
                  row.source.urlId,
                  row.target.urlId,
                  row.placement,
                  row.flags,
                  row.anchor,
                  row.emptyAnchor,
                  row.requested,
                ])
              }
              columns={[
                {
                  id: 'path',
                  title: t(incoming ? 'auSourcePage' : 'auTargetPage'),
                  mobile: true,
                  display: (row) => {
                    const target = incoming ? row.source : row.target
                    return (
                      <Button
                        variant="link"
                        onClick={() =>
                          openSite(site, '/content', { report: auditId, url: target.urlId })
                        }
                      >
                        <bdi>{target.path}</bdi>
                      </Button>
                    )
                  },
                },
                {
                  id: 'anchor',
                  title: t('auAnchor'),
                  mobile: true,
                  display: (row) => (
                    <div className="ct-name">
                      <bdi>{row.emptyAnchor ? t('auEmptyAnchor') : (row.anchor ?? '–')}</bdi>
                      <span className="sub">{t(`place_${row.placement}`)}</span>
                    </div>
                  ),
                },
                { id: 'count', title: t('auOccurrences'), numeric: true, display: (row) => row.count },
                {
                  id: 'status',
                  title: t('statusHttp'),
                  display: (row) =>
                    row.status === null ? (
                      '–'
                    ) : (
                      <Badge tone={row.status >= 400 ? 'red' : 'teal'}>{row.status}</Badge>
                    ),
                },
              ]}
            />
            {links.total > links.rows.length && (
              <footer className="ct-empty">
                {t('ctLinkLimit', { count: links.rows.length, total: links.total })}
              </footer>
            )}
          </>
        )}
      </Panel>
      {links && page.facts && (!incoming || (links.total === 0 && page.incoming === 0)) && (
        <Panel title={t(incoming ? 'ctSources' : 'ctTargets')}>
          {links.total === links.rows.length ? (
            <Suggestions
              page={page}
              summary={summary}
              incoming={incoming}
              linked={new Set(links.rows.map((row) => (incoming ? row.source : row.target).urlId))}
            />
          ) : (
            <MoreTargets page={page} summary={summary} links={links} />
          )}
        </Panel>
      )}
    </>
  )
}
