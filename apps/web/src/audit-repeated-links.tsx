import { Badge, Panel } from '@crawlfoundry/ui'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { LinkFacts, RepeatedLinkState, Rule } from '@crawlfoundry/contracts/evidence'
import { usePage } from './context.ts'
import { useAuditStats } from './audit-statistics-data.tsx'

export type Repeated = NonNullable<LinkFacts['repeated']>
const ruleState: Partial<Record<Rule, RepeatedLinkState>> = {
  link_broken: 'broken',
  link_redirect: 'redirect',
  link_noindex: 'noindex',
  link_canonical: 'canonical',
  link_nofollow: 'nofollow',
}
const stateTone = {
  broken: 'red',
  redirect: 'amber',
  noindex: 'amber',
  canonical: 'blue',
  nofollow: 'neutral',
} as const

// Navigation and footer links count once, on the first page in crawl order
// that carries them. The run lists every such problem target once.
export function useRepeatedLinks(auditId: AuditId | undefined): Repeated {
  return useAuditStats({ part: 'repeated', auditId: auditId! }, !!auditId).data?.links ?? []
}

// One quiet line per template link behind a link finding.
export function RepeatedNote({ links, rule }: { links: Repeated; rule: Rule | undefined }) {
  const { t, locale } = usePage()
  const state = rule && ruleState[rule]
  const hits = state ? links.filter((link) => link.states.includes(state)) : []
  if (!state || !hits.length) return null
  return (
    <span className="audit-repeated sub">
      {hits.slice(0, 2).map((link) => (
        <span key={link.path}>
          <bdi>{link.path}</bdi> · {t(`auRepeated_${state}`)} ·{' '}
          {t('auRepeatedPages', { count: link.pages, pages: link.pages.toLocaleString(locale) })}
        </span>
      ))}
    </span>
  )
}

// Template links of one page with their problem states, in the page detail.
export function RepeatedLinks({ links }: { links: Repeated | undefined }) {
  const { t, locale } = usePage()
  if (!links?.length) return null
  return (
    <Panel className="ax-findings audit-repeated-links" title={t('auRepeatedTitle')}>
      {links.map((link) => (
        <div className="ax-finding amber" key={link.path}>
          <div className="ax-finding-main">
            <strong>
              <bdi>{link.path}</bdi>
            </strong>
            <span className="sub">
              {t('auRepeatedPages', { count: link.pages, pages: link.pages.toLocaleString(locale) })}
            </span>
          </div>
          <span className="audit-flags">
            {link.states.map((state) => (
              <Badge key={state} tone={stateTone[state]}>
                {t(`auRepeated_${state}`)}
              </Badge>
            ))}
          </span>
        </div>
      ))}
    </Panel>
  )
}
