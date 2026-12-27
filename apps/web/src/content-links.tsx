import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { Button, DataTable } from '@crawlfoundry/ui'
import type { Insight } from './audit-state.tsx'
import { linkTargets } from '@crawlfoundry/contracts/content-signals'
import { useObservedPages } from './content-source.tsx'
import { usePage } from './context.ts'

type Context = { page: PageInsight; summary: AuditSummary }

// Pages of the same audit that could link to or from this one.
export function Suggestions({
  page,
  summary,
  linked,
  incoming = false,
  open,
}: Context & { linked: Set<string>; incoming?: boolean; open: (candidate: PageInsight) => void }) {
  const { t } = usePage()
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
              <Button variant="link" onClick={() => open(candidate)}>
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
      <footer className="audit-foot sub">{t(incoming ? 'ctSourceNote' : 'ctTargetNote')}</footer>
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
