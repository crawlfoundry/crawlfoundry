import { useMemo, useState } from 'react'
import { Badge, Button, DataTable, Field, Notice, Panel, Segments, Select } from '@crawlfoundry/ui'
import { type DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { normalize, rivalLimit } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { marketSourceLabel } from './backlinks-market.tsx'
import { Pages } from './documents.tsx'
import { intentLabels } from './domain-overview-table.tsx'
import { scaleText, type Channel } from './domain-overview-snapshot-data.ts'
import { DirectComparison } from './domains-comparison.tsx'
import {
  inScope,
  movement,
  rankingRivals,
  searchIntent,
  type IntentFilter,
  type Scope,
} from './domains-data.ts'
import {
  brandGroup,
  snapshotComparison,
  weakerPage,
  type BrandFilter,
  type SnapshotComparison,
} from './domains-snapshot-data.ts'
import { Suggestions } from './domains-suggestions.tsx'

const brands = {
  all: 'dmBrands',
  brand: 'dmBranded',
  generic: 'dmGeneric',
  unknown: 'dmUnknownBrand',
} as const
const intents = { all: 'doAllIntents', ...intentLabels, unknown: 'doUnknownIntent' } as const
type Term = SnapshotComparison['rows'][number]
const limit = 50

function ImportedKeywords({
  data,
  rival,
  basis,
  channel,
}: {
  data: SnapshotComparison
  rival: number
  basis: number
  channel: Channel
}) {
  const { t, locale } = usePage()
  const [page, go] = useState(1)
  const [text, search] = useState('')
  type View = Scope | 'dmWeakPage'
  const [scope, change] = useState<View>('kwTrackAll')
  const scopes: View[] = [
    'kwTrackAll',
    'dmShared',
    'dmOnlyRival',
    'dmOnlyUs',
    'dmBehind',
    'dmAhead',
    'dmNeither',
    'dmUncertain',
  ]
  if (data.domains.length > 2)
    scopes.push('dmAllShared', 'dmOwnExclusive', 'dmRivalExclusive', 'dmAnyRival')
  if (channel === 'organic') scopes.push('dmWeakPage')
  const query = normalize(text)
  const rows = data.rows.filter((row) => {
    if (
      query &&
      !normalize(row.phrase).includes(query) &&
      !row.latest.urls.some((url) => url && normalize(url).includes(query))
    )
      return false
    return scope === 'dmWeakPage'
      ? weakerPage(row.latest.hits[0], row.latest.hits[rival])
      : inScope(row, scope, rival)
  })
  function result(row: Term, index: number) {
    const hit = row.latest.hits[index]
    const change = movement(row, index)
    return (
      <div className="dm-market-hit">
        <strong>
          <bdi>{data.domains[index]}</bdi> ·{' '}
          {hit ? '#' + hit.position : t(row.latest.observed[index] ? 'dmNoMatch' : 'dmUncertain')}
        </strong>
        {hit && (
          <>
            <a href={hit.url} target="_blank" rel="noopener noreferrer">
              <bdi>{hit.url}</bdi>
            </a>
            {hit.absolute !== undefined && (
              <span className="sub">
                {t('kwAbs')} {hit.absolute}
              </span>
            )}
            {hit.authority && <span className="sub">{scaleText(hit.authority, locale)}</span>}
          </>
        )}
        {change !== null && (
          <span className="sub">
            {t('dmEarlier')} · {row.prior?.ranks[index] ?? t('dmNoMatch')}
          </span>
        )}
      </div>
    )
  }
  return (
    <Panel className="table-panel feature-data dm-import-results" title={t('dmPages')}>
      <div className="feature-toolbar">
        <Field
          label={t('doFind')}
          value={text}
          change={(value) => {
            search(value)
            go(1)
          }}
          maxLength={180}
        />
        <Select<View>
          label={t('kwFilter')}
          value={scope}
          options={scopes.map((value) => ({ value, label: t(value) }))}
          change={(value) => {
            change(value)
            go(1)
          }}
        />
        <span className="sub">{t('doMatches', { n: rows.length, total: data.rows.length })}</span>
        <Pages page={page} total={rows.length} limit={limit} change={go} />
      </div>
      {scope === 'dmWeakPage' && <div className="feature-pad sub">{t('dmWeakHelp')}</div>}
      <DataTable
        caption={t('dmPages')}
        rows={rows.slice((page - 1) * limit, page * limit)}
        identify={(row) => row.phrase}
        columns={[
          {
            id: 'keyword',
            title: t('keyword'),
            mobile: true,
            display: (row) => (
              <div className="item-name">
                <strong>
                  <bdi>{row.phrase}</bdi>
                </strong>
                <div className="sub">
                  {t(intents[searchIntent(row)])} · {t(brands[brandGroup(row)])}
                </div>
                {row.stats?.volume != null && (
                  <div className="sub">
                    {t('kwVolume')} · {row.stats.volume.toLocaleString(locale)}
                  </div>
                )}
                {row.traffic !== undefined && (
                  <div className="sub">
                    {t('dmImportedTraffic', { domain: data.domains[basis] ?? '' })} ·{' '}
                    {row.traffic.toLocaleString(locale)}
                  </div>
                )}
              </div>
            ),
          },
          {
            id: 'hits',
            title: t('dmPositionsByDomain'),
            mobile: true,
            display: (row) => {
              const matches = rankingRivals(row)
              return (
                <div className="dm-market-comparison">
                  {result(row, 0)}
                  <div className="stack compact">
                    {!row.latest.hits[rival] && result(row, rival)}
                    {matches.map(({ index }) => (
                      <div key={index}>{result(row, index)}</div>
                    ))}
                  </div>
                </div>
              )
            },
          },
        ]}
        empty={
          <Notice
            title={t('kwNoResults')}
            icon="filter"
            action={
              <Button
                onClick={() => {
                  search('')
                  change('kwTrackAll')
                  go(1)
                }}
              >
                {t('kwReset')}
              </Button>
            }
          />
        }
      />
    </Panel>
  )
}

export function MarketComparison({
  snapshot,
  previous,
  own,
  rivals,
  active,
  focus,
  add,
  overview,
}: {
  snapshot: DomainSnapshot
  previous: DomainSnapshot | null
  own: string
  rivals: string[]
  active: string | undefined
  focus: (domain: string) => void
  add: (domain: string) => void
  overview: () => void
}) {
  const { t, locale } = usePage()
  const [channel, select] = useState<Channel>(() =>
    snapshot.rows.some((row) => row.organic) ? 'organic' : 'paid',
  )
  const [brand, setBrand] = useState<BrandFilter>('all')
  const [intent, setIntent] = useState<IntentFilter>('all')
  const data = useMemo(
    () => snapshotComparison(snapshot, previous, [own, ...rivals], channel, brand, intent),
    [snapshot, previous, own, rivals, channel, brand, intent],
  )
  const basis = data.domains.indexOf(snapshot.domain)
  const selected = active ? data.domains.indexOf(active) : -1
  const channelTitle = t(channel === 'organic' ? 'kwOrganic' : 'dmPaid')
  return (
    <>
      <Panel
        title={t('dmSnapshot', { domain: snapshot.domain })}
        className="dm-direct"
        tools={
          <Segments<Channel>
            label={t('dmChannel')}
            value={channel}
            change={select}
            options={[
              { value: 'organic', label: t('kwOrganic') },
              { value: 'paid', label: t('dmPaid') },
            ]}
          />
        }
      >
        <div className="feature-toolbar">
          <Select<BrandFilter>
            label={t('dmBrandFilter')}
            value={brand}
            change={setBrand}
            options={(Object.keys(brands) as BrandFilter[]).map((value) => ({
              value,
              label: t(brands[value]),
            }))}
          />
          <Select<IntentFilter>
            label={t('kwIntent')}
            value={intent}
            change={setIntent}
            options={(Object.keys(intents) as IntentFilter[]).map((value) => ({
              value,
              label: t(intents[value]),
            }))}
          />
          {active !== snapshot.domain && (
            <Button icon="search" onClick={overview}>
              {t('domainOverview')} · {snapshot.domain}
            </Button>
          )}
        </div>
        <div className="dm-scope stack compact sub">
          <div className="feature-row">
            <strong>
              {channelTitle} · {t('dmChannelSample', { count: data.rows.length, total: data.total })}
            </strong>
            <span>
              {formatDay(snapshot.date, locale)} · {t('kwDepth')} {snapshot.depth}
            </span>
            {data.prior && data.rows.some((row) => row.prior) ? (
              <span>
                {t('dmEarlier')} · {formatDay(data.prior.date, locale)}
              </span>
            ) : (
              <span>{t('dmNoHistory')}</span>
            )}
            {snapshot.partial && <Badge tone="amber">{t('dmPartial')}</Badge>}
          </div>
          <div className="feature-row">
            <span>
              {t('dmSource')} · <bdi>{marketSourceLabel(snapshot, t)}</bdi>
            </span>
            {snapshot.total !== undefined && (
              <span>
                {snapshot.delivery
                  ? t('doMatches', { n: snapshot.rows.length, total: snapshot.total })
                  : t('dmImportSize', { count: snapshot.rows.length, total: snapshot.total })}
              </span>
            )}
            {channel === 'organic' &&
              brand === 'all' &&
              intent === 'all' &&
              snapshot.traffic !== undefined && (
                <span>
                  {t('dmImportedTraffic', { domain: snapshot.domain })} ·{' '}
                  {snapshot.traffic.toLocaleString(locale)}
                </span>
              )}
            {snapshot.authority && (
              <span>
                <bdi>{snapshot.domain}</bdi> · {scaleText(snapshot.authority, locale)}
              </span>
            )}
          </div>
          <span>{t('dmSampleNote')}</span>
        </div>
      </Panel>
      {!snapshot.rows.length ? (
        <Notice title={t('dmEmptyImport')} icon="search" />
      ) : !data.total ? (
        <Notice
          title={t('kwNoResults')}
          icon="filter"
          action={
            <Button
              onClick={() => {
                setBrand('all')
                setIntent('all')
              }}
            >
              {t('kwReset')}
            </Button>
          }
        />
      ) : !data.rows.length ? (
        <Notice title={t('dmChannelMissing', { channel: channelTitle })} icon="search" />
      ) : active && selected > 0 ? (
        <>
          <DirectComparison
            key={JSON.stringify([data.domains, channel, brand, intent])}
            data={data}
            imported={{ channel, paid: data.paid, source: marketSourceLabel(snapshot, t) }}
            active={active}
            focus={focus}
          />
          <ImportedKeywords
            key={JSON.stringify([data.domains, active, channel, brand, intent])}
            data={data}
            basis={basis}
            rival={selected}
            channel={channel}
          />
        </>
      ) : (
        <Notice title={t('dmStart')} icon="search" />
      )}
      {rivals.length < rivalLimit && data.suggestions.length > 0 && (
        <div className="dm-examples">
          <Suggestions items={data.suggestions} add={add} />
        </div>
      )}
    </>
  )
}
