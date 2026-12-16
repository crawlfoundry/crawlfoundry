import { useState } from 'react'
import { Badge, Button, Dialog, Notice, Panel, Values } from '@crawlfoundry/ui'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { formatDay } from './analytics-labels.ts'
import { useLatestBacklinks } from './backlinks-source.ts'
import type { LinkGroup } from './backlinks-data.ts'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { linkProfile, type LinkProfile } from './domain-overview-data.ts'
import { ResultPanel } from './feature-state.tsx'
import { regionParams } from './keyword-research-opportunities.ts'

export function LocalLinks({ market }: { market: Market }) {
  const { t, site, locale, openSite, search } = usePage()
  const query = useLatestBacklinks()
  return (
    <ResultPanel query={query}>
      {(doc) => {
        const action = (
          <Button
            icon="link"
            onClick={() =>
              openSite(site, '/backlinks', {
                entry: doc?.id,
                url: site.domain,
                linkScope: 'domain',
                ...regionParams(market),
                kwLocation: market.location ?? undefined,
                zeit: search.zeit,
              })
            }
          >
            {t('blOpen')}
          </Button>
        )
        if (!doc) return <Notice title={t('ovNoLinks')} action={action} />
        const links = linkProfile(doc.body)
        const count = (n: number) => (!n && links.partial ? '–' : n.toLocaleString(locale))
        return (
          <>
            <Panel title={t('blSiteLinks')} tools={action} className="do-summary">
              <div className="feature-pad feature-row">
                <strong>{t('doLinksAsOf', { date: formatDay(links.date, locale) })}</strong>
                <bdi>{doc.title}</bdi>
                {links.partial && <Badge tone="amber">{t('blPartial')}</Badge>}
              </div>
              <Values
                items={[
                  { label: t('doActiveLinks'), value: count(links.active), icon: 'link' },
                  { label: t('blDomains'), value: count(links.domains), icon: 'globe', tone: 'blue' },
                  { label: t('blLost'), value: count(links.lost), icon: 'trend', tone: 'amber' },
                ]}
              />
              <p className="do-foot sub">{t('doLinkDate')}</p>
            </Panel>
            <LinkGroups profile={links} />
          </>
        )
      }}
    </ResultPanel>
  )
}

export function LinkGroups({ profile }: { profile: LinkProfile }) {
  const { t, locale } = usePage()
  const [detail, open] = useState<LinkGroup>()
  if (!profile.active) return null
  return (
    <div className="do-pair">
      {(
        [
          ['blDomains', profile.referring],
          ['blAnchors', profile.anchors],
        ] as const
      ).map(([label, groups]) => (
        <Panel key={label} title={t(label)}>
          <p className="feature-pad sub">
            {t('doLinkSample', {
              n: profile.active,
              date: formatDay(profile.date, locale),
            })}{' '}
            {profile.partial && t('blPartial')}
          </p>
          {groups.map((group) => (
            <Button
              key={group.key}
              variant="ghost"
              className="do-link-row"
              aria-haspopup="dialog"
              onClick={() => open(group)}
            >
              <bdi>{group.key || t('blNoAnchor')}</bdi>
              <strong>{group.active.toLocaleString(locale)}</strong>
            </Button>
          ))}
        </Panel>
      ))}
      {detail && <LinkEvidence group={detail} profile={profile} close={() => open(undefined)} />}
    </div>
  )
}

function LinkEvidence({
  group,
  profile,
  close,
}: {
  group: LinkGroup
  profile: LinkProfile
  close: () => void
}) {
  const { t, locale } = usePage()
  const [page, show] = useState(1)
  const limit = 10
  return (
    <Dialog title={group.key || t('blNoAnchor')} close={close} closeLabel={t('close')}>
      <div className="stack compact">
        <div className="feature-row sub">
          <bdi>{profile.domain}</bdi>
          {formatDay(profile.date, locale)}
          {profile.partial && <Badge tone="amber">{t('blPartial')}</Badge>}
        </div>
        {group.links.slice((page - 1) * limit, page * limit).map((link) => (
          <div className="stack compact do-link-evidence" key={link.id}>
            <strong>
              <bdi>{link.anchor ?? t('blNoAnchor')}</bdi> ·{' '}
              {t(link.follow === null ? 'blUnknown' : link.follow ? 'blFollow' : 'blNoFollow')}
            </strong>
            <div>
              {t('blSource')} ·{' '}
              <a href={link.from} target="_blank" rel="noopener noreferrer">
                <bdi>{link.from}</bdi>
              </a>
            </div>
            <div>
              {t('blDestination')} ·{' '}
              <a href={link.to} target="_blank" rel="noopener noreferrer">
                <bdi>{link.to}</bdi>
              </a>
            </div>
            {link.first && (
              <div className="sub">
                {t('blFirst')} · {formatDay(link.first, locale)}
              </div>
            )}
          </div>
        ))}
        <Pages page={page} total={group.links.length} limit={limit} change={show} />
      </div>
    </Dialog>
  )
}
