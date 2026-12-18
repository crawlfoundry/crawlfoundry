import type { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { Badge, Button, Notice, Panel, Segments, Values } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { marketSourceLabel } from './backlinks-market.tsx'
import { usePage } from './context.ts'
import { currency } from './keyword-library-data.ts'
import { rankProfile, type DomainProfile } from './domain-overview-data.ts'
import { KeywordTraffic } from './domain-overview-traffic.tsx'
import { DomainHistory } from './domain-overview-history.tsx'
import { DomainPages } from './domain-overview-pages.tsx'
import { RivalGroup } from './domains-rival-group.tsx'
import { Keywords, Overview } from './domain-overview-rankings.tsx'
import { usePicks } from './domain-overview-transfer.tsx'
import { comparableSnapshot, snapshotRows, type Channel } from './domain-overview-snapshot-data.ts'

export type DomainView = 'overview' | 'rankings' | 'opportunities' | 'pages' | 'history' | 'links'

function Summary({
  snapshot,
  profile,
  more,
}: {
  snapshot: DomainSnapshot
  profile: DomainProfile
  more: (filter?: string) => void
}) {
  const { t, locale } = usePage()
  const { authority, traffic, trafficValue } = snapshot
  const hasSummary = !!authority || traffic !== undefined || !!trafficValue
  if (!hasSummary && profile.traffic === null) return null
  const ratio = authority && authority.value / authority.max
  return (
    <Panel className="do-summary">
      {hasSummary && (
        <Values
          items={[
            {
              label: t('doAuthority'),
              icon: 'shield',
              tone: 'neutral',
              value: authority
                ? authority.value.toLocaleString(locale) + ' / ' + authority.max.toLocaleString(locale)
                : '–',
              note:
                authority && ratio !== undefined
                  ? authority.name +
                    ' · ' +
                    t(ratio < 1 / 3 ? 'blScaleLow' : ratio > 2 / 3 ? 'blScaleHigh' : 'blScaleMiddle')
                  : t('doFeatureUnknown'),
            },
            {
              label: t('doOrganicTraffic'),
              icon: 'trend',
              tone: 'neutral',
              value: traffic?.toLocaleString(locale) ?? '–',
            },
            {
              label: t('doTrafficValue'),
              icon: 'wallet',
              tone: 'neutral',
              value: currency(trafficValue, locale),
            },
          ]}
        />
      )}
      <div className="do-foot stack compact">
        <KeywordTraffic profile={profile} inspect={more} />
        <span className="sub">
          {authority && t('doAuthorityAdvice') + ' '}
          {(traffic !== undefined || trafficValue || profile.traffic !== null) && t('doTrafficNote')}
        </span>
      </div>
    </Panel>
  )
}

export function ImportedDomain({
  snapshot,
  previous,
  view,
  more,
}: {
  snapshot: DomainSnapshot
  previous: DomainSnapshot | null
  view: Exclude<DomainView, 'links'>
  more: (filter?: string) => void
}) {
  const { t, locale, search, go, path, site } = usePage()
  // Chosen terms stay with this snapshot across both keyword views, channels and filters.
  const picks = usePicks(
    JSON.stringify([
      site.workspaceId,
      site.accessRevision,
      search.marketDoc ?? null,
      snapshot.domain,
      snapshot.market,
      snapshot.date,
      snapshot.source,
    ]),
  )
  const prior = comparableSnapshot(snapshot, previous)
  const organic = snapshotRows(snapshot, prior, 'organic')
  const paid = snapshotRows(snapshot, prior, 'paid')
  const channel: Channel =
    view === 'rankings' &&
    (search.status === 'paid' || (search.status !== 'organic' && !organic.length && paid.length > 0))
      ? 'paid'
      : 'organic'
  const rows = channel === 'organic' ? organic : paid
  const profile = rankProfile(rows, rows.filter((row) => row.previousHit !== undefined).length)
  const scope = { data: snapshot, market: snapshot.market, profile }
  const paidSummary = paid.length
    ? {
        paid: {
          hits: paid.filter((row) => row.hit).length,
          checked: paid.filter((row) => row.observed).length,
        },
      }
    : {}
  const completeEmpty = !snapshot.partial && snapshot.total === 0
  return (
    <>
      <div className="do-source">
        <div className="feature-row split">
          <span>
            <bdi>{marketSourceLabel(snapshot, t)}</bdi> · {formatDay(snapshot.date, locale)}
          </span>
          <Badge tone={snapshot.partial ? 'amber' : 'teal'}>
            {t(snapshot.partial ? 'mkPartial' : 'mkComplete')}
          </Badge>
        </div>
        <div className="feature-row split sub">
          <span>
            {snapshot.total === undefined
              ? t('doRows', { n: snapshot.rows.length })
              : t('doMatches', { n: snapshot.rows.length, total: snapshot.total })}
            {' · '}
            {t('kwDepth')} {snapshot.depth}
            {prior && (
              <>
                {' '}
                · {t('dmEarlier')} {formatDay(prior.date, locale)}
              </>
            )}
          </span>
          {snapshot.delivery !== 'purchase' && (
            <span>{t(snapshot.delivery === 'library' ? 'doLibrarySaved' : 'doImportCost')}</span>
          )}
        </div>
      </div>
      {view === 'overview' && <Summary snapshot={snapshot} profile={profile} more={more} />}
      {view === 'rankings' && (
        <Segments
          label={t('dmChannel')}
          value={channel}
          options={[
            { value: 'organic', label: t('kwOrganic') },
            { value: 'paid', label: t('dmPaid') },
          ]}
          change={(value) => go(path, { ...search, status: value, page: undefined, filter: undefined })}
        />
      )}
      {view === 'history' ? (
        <DomainHistory snapshot={snapshot} />
      ) : !rows.length ? (
        <Notice
          title={t(completeEmpty ? 'doEmptySnapshot' : channel === 'paid' ? 'doNoPaid' : 'doNoOrganic')}
          action={
            view === 'overview' && paid.length > 0 ? (
              <Button onClick={() => more('paid')}>{t('dmPaid')}</Button>
            ) : null
          }
        />
      ) : (
        <>
          <div className="feature-row split sub">
            <span>
              {t(channel === 'organic' ? 'kwOrganic' : 'dmPaid')} ·{' '}
              {t('dmChannelSample', { count: profile.checked, total: snapshot.rows.length })}
            </span>
            {(snapshot.partial || profile.checked < rows.length) && <span>{t('dmSampleNote')}</span>}
          </div>
          {view === 'overview' ? (
            <>
              <Overview {...scope} {...paidSummary} more={more} />
              <RivalGroup data={snapshot} market={snapshot.market} />
            </>
          ) : view === 'pages' ? (
            <DomainPages {...scope} />
          ) : (
            <Keywords
              {...scope}
              key={view + channel}
              opportunities={view === 'opportunities'}
              picks={picks}
            />
          )}
        </>
      )}
      {view !== 'history' && (
        <details className="panel do-method">
          <summary>{t('doMethod')}</summary>
          <p className="feature-pad sub">
            {t('dmSampleNote')} {t('doImportedChanges')} {view === 'opportunities' && t('klScenario')}
          </p>
        </details>
      )}
    </>
  )
}
