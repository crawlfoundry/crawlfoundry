import { useState } from 'react'
import { Badge, Button, Panel } from '@crawlfoundry/ui'
import type { Authority, MarketLinks } from '@crawlfoundry/contracts/documents'
import { usePage, useSessionPage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import {
  authorityScales,
  compareLinks,
  linkQuality,
  profile,
  pairCount,
  upperThird,
  type Evidence,
} from './backlinks-analysis.ts'
import { auditCoverage } from './backlinks-audit.ts'
import {
  linksFor,
  reportStart,
  type Backlink,
  type ImportedLink,
  type LinkView,
} from './backlinks-data.ts'
import { Counts } from './backlinks-overview.tsx'
import { regionParams } from './keyword-research-opportunities.ts'
import type { Locale, Translate } from './messages.ts'
import { Pages } from './documents.tsx'

const score = (value: number, locale: Locale) =>
  value.toLocaleString(locale, { maximumSignificantDigits: 15 })

export function marketSourceLabel(
  item: Pick<MarketLinks, 'source' | 'sourceVersion' | 'origin'>,
  t: Translate,
) {
  return [item.source, item.sourceVersion, t(item.origin === 'history' ? 'mkHistory' : 'mkSnapshot')]
    .filter(Boolean)
    .join(' · ')
}

function scalePosition(authority: Authority, t: Translate) {
  const ratio = authority.value / authority.max
  return t(ratio < 1 / 3 ? 'blScaleLow' : upperThird(authority) ? 'blScaleHigh' : 'blScaleMiddle')
}

export function ImportedProof({ item }: { item: ImportedLink }) {
  const { t, locale } = useSessionPage()
  const { authority } = item
  return (
    <>
      <dt>{t('blTargetState')}</dt>
      <dd>
        {item.status === undefined ? t('blUnmeasured') : 'HTTP ' + item.status}
        {item.status !== undefined && item.status < 200 && <div className="sub">{t('blInterim')}</div>}
      </dd>
      <dt>{t('blPlatform')}</dt>
      <dd>{item.platform ?? t('blNoPlatform')}</dd>
      <dt>{t('blAuthority')}</dt>
      <dd>
        {authority ? (
          <>
            <strong>
              {authority.name} · {score(authority.value, locale)} / {score(authority.max, locale)}
            </strong>
            <div className="sub">
              {scalePosition(authority, t)}. {t('blScaleAdvice')}
            </div>
          </>
        ) : (
          t('blUnknown')
        )}
      </dd>
    </>
  )
}

export function ImportedQuality({ rows, open }: { rows: Backlink[]; open: (filter: Evidence) => void }) {
  const { t, locale } = useSessionPage()
  const [page, change] = useState(1)
  const scales = authorityScales(rows)
  const total = rows.filter((row) => !row.lost).length
  const lost = rows.flatMap((row) =>
    row.lost && row.imported?.authority ? [row.imported.authority] : [],
  )
  const high = lost.filter(upperThird).length
  if (!total && !lost.length) return null
  const count = scales.reduce((sum, scale) => sum + scale.count, 0)
  return (
    <Panel title={t('blAuthority')}>
      <div className="feature-pad stack compact">
        {total > 0 && <strong>{t('blAuthorityCoverage', { count, total })}</strong>}
        {count > 0 && (
          <>
            <div className="feature-list bl-leaders">
              {scales.slice((page - 1) * 5, page * 5).map(({ name, max, low, high, count }) => (
                <Button
                  key={JSON.stringify([name, max])}
                  variant="row"
                  onClick={() => open({ kind: 'authority', name, max })}
                >
                  <span>
                    {name}
                    <span className="sub">
                      {score(low, locale)}
                      {high !== low && '–' + score(high, locale)} / {score(max, locale)}
                    </span>
                  </span>
                  <strong>{t('blReferences', { count })}</strong>
                </Button>
              ))}
            </div>
            {scales.length > 5 && <Pages page={page} total={scales.length} limit={5} change={change} />}
          </>
        )}
        {total > 0 && <p className="sub">{t(count ? 'blScaleNote' : 'blNoAuthority')}</p>}
        {lost.length > 0 && (
          <>
            <p className="sub">{t('blLostScale', { count: lost.length, total: rows.length - total })}</p>
            {high > 0 && (
              <div>
                <Button onClick={() => open({ kind: 'highLoss' })}>
                  {t('blHighLoss')} <Badge>{high}</Badge>
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Panel>
  )
}

export function MarketLinkSummary({
  snapshot,
  market,
  previous,
  open,
}: {
  snapshot: MarketLinks
  market: MarketLinks['market']
  previous: MarketLinks | null
  open: () => void
}) {
  const { t, locale, search, site, openSite } = usePage()
  const target = { host: snapshot.domain, path: '' }
  const period = search.zeit ?? '30'
  const start = reportStart(snapshot, period)
  const rows = linksFor(snapshot, target, period, start)
  const activity = profile(rows, snapshot.domain, snapshot.date, period, start)
  const quality = linkQuality(rows, snapshot.domain)
  const checked = auditCoverage(rows)
  const changes = previous && compareLinks(snapshot, previous, target, period, start)?.changes
  function inspect(report: LinkView, status: 'active' | 'new' | 'lost', filter?: 'broken') {
    openSite(site, '/backlinks', {
      ...regionParams(market),
      kwLocation: market.location ?? undefined,
      zeit: period,
      marketDoc: search.marketDoc,
      linkDoc: search.linkDoc,
      term: snapshot.domain,
      ansicht: 'links',
      report,
      status,
      filter,
    })
  }
  return (
    <Panel
      title={t('blTitle')}
      tools={
        <Button icon="link" onClick={open}>
          {t('blOpen')}
        </Button>
      }
    >
      <div className="feature-pad stack compact bl-meta">
        <div className="feature-row">
          <strong>{snapshot.domain}</strong>
          <span className="sub">
            {marketSourceLabel(snapshot, t)} · {formatDay(snapshot.date, locale)}
          </span>
          {snapshot.partial && <Badge tone="amber">{t('blPartial')}</Badge>}
        </div>
        <Counts
          quality={quality}
          activity={activity}
          partial={snapshot.partial}
          open={(key) => (key === 'domains' ? inspect('domain', 'active') : inspect('links', key))}
        />
        <div className="feature-row">
          <Button disabled={!quality.count} onClick={() => inspect('anchor', 'active')}>
            {t('blAnchors')}
          </Button>
          <Button disabled={!quality.pages} onClick={() => inspect('to', 'active')}>
            {t('blPages')}{' '}
            <Badge>
              {!quality.pages && snapshot.partial ? '–' : quality.pages.toLocaleString(locale)}
            </Badge>
          </Button>
          <Button disabled={!checked.counts.broken} onClick={() => inspect('links', 'active', 'broken')}>
            {t('blBrokenLinks')}{' '}
            <Badge>
              {!checked.counts.broken && (snapshot.partial || checked.measured < checked.total)
                ? '–'
                : checked.counts.broken.toLocaleString(locale)}
            </Badge>
          </Button>
        </div>
        <p className="sub">
          {t('blTotals', { target: snapshot.domain })}{' '}
          {t('blReportedCoverage', { count: checked.measured, total: checked.total })}
        </p>
        {previous && changes && (
          <div className="feature-row">
            {formatDay(previous.date, locale)} → {formatDay(snapshot.date, locale)}
            <Badge tone="teal">{t('blAddedPairs', { count: pairCount(changes.added) })}</Badge>
            <Badge>{t('blRemovedPairs', { count: pairCount(changes.removed) })}</Badge>
          </div>
        )}
      </div>
    </Panel>
  )
}
