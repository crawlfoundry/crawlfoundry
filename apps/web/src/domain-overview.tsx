import { useState } from 'react'
import { Button, Dialog, Field, Notice, PageHeader, Select } from '@crawlfoundry/ui'
import { LoadProblem } from './evidence.tsx'
import { Market } from '@crawlfoundry/contracts/keywords'
import type { Settings } from '@crawlfoundry/contracts/settings'
import { usePage, type Search } from './context.ts'
import { candidate } from './domains-data.ts'
import { ResultPanel } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import { regionParams } from './keyword-region.ts'
import { euro } from './order-money.tsx'
import { useShared, type Shared } from './domain-view-model.ts'
import { BuyDialog } from './domain-view-buy.tsx'
import { Measured, OpportunitiesTab, OverviewTab } from './domain-view-overview.tsx'
import { Row } from './domain-view-parts.tsx'
import { Sources } from './domain-view-sources.tsx'
import { RankingsTab } from './domain-view-rankings.tsx'
import { MarketTab } from './domain-view-market.tsx'
import { HistoryTab, Stands } from './domain-view-history.tsx'
import { Ghost } from './domain-view-charts.tsx'

// The domain overview: one domain in one market from the domain profile, own
// or foreign. Tabs are addresses, the period comes from the head and every
// purchase is confirmed with its itemized price first.

type Tab = 'overview' | 'opportunities' | 'rankings' | 'market' | 'history'
const spans: Record<string, number> = { '7': 7, '30': 30, '90': 90, '180': 180, '365': 365, '480': 480 }

function DomainDialog({
  domain,
  market,
  apply,
  close,
}: {
  domain: string
  market: Market
  apply: (domain: string, market: Market) => void
  close: () => void
}) {
  const { t, site, locale } = usePage()
  const [text, setText] = useState(domain)
  const [selection, select] = useState(market)
  const [invalid, warn] = useState(false)
  const countries = new Intl.DisplayNames(locale, { type: 'region' })
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const markets = Market.shape.market.options.flatMap((m) =>
    Market.shape.language.options.map((language) => ({
      market: m,
      language,
      value: m + '-' + language,
      label: [countries.of(m), languages.of(language)].join(' · '),
    })),
  )
  const target = candidate(text, []).domain
  return (
    <Dialog title={t('dvOtherDomain')} close={close} closeLabel={t('close')}>
      <form
        className="dv-domain-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!target) return warn(true)
          apply(target, selection)
        }}
      >
        <Field
          label={t('doDomain')}
          value={text}
          autoComplete="off"
          maxLength={262}
          change={(value) => {
            setText(value)
            warn(false)
          }}
        />
        <Select
          label={t('krMarket')}
          value={selection.market + '-' + selection.language}
          options={markets}
          change={(value) => {
            const next = markets.find((item) => item.value === value)
            if (next)
              select({
                ...selection,
                location: next.market === selection.market ? selection.location : null,
                market: next.market,
                language: next.language,
              })
          }}
        />
        <Select
          label={t('kwDevice')}
          value={selection.device}
          options={Market.shape.device.options.map((value) => ({
            value,
            label: t(value === 'mobile' ? 'kwMobile' : 'kwDesktop'),
          }))}
          change={(device) => select({ ...selection, device })}
        />
        {invalid && <Notice alert title={t('domainHint')} tone="amber" />}
        <div className="dv-buy-foot">
          {domain !== site.domain && (
            <Button variant="link" onClick={() => apply(site.domain, selection)}>
              {t('doOwn', { domain: site.domain })}
            </Button>
          )}
          <span className="dv-grow" />
          <Button onClick={close}>{t('cancel')}</Button>
          <Button type="submit" variant="primary">
            {t('dmAnalyze')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function View({ settings }: { settings: Settings }) {
  const { site, search, go, path, href, t, locale } = usePage()
  const { domain } = candidate(search.term ?? site.domain, [])
  const target = domain ?? site.domain
  const market: Market = {
    market: search.kwMarket ?? settings.market,
    language: search.kwLanguage ?? settings.language,
    device: search.kwDevice ?? 'desktop',
    engine: 'google',
    location: search.kwLocation ?? null,
  }
  const span = spans[search.zeit ?? '90'] ?? 90
  const shared = useShared(target, market, span)
  const [asking, ask] = useState(false)
  const tab: Tab = search.doTab ?? 'overview'
  const tabSearch = (id: Tab): Search => ({ ...search, doTab: id === 'overview' ? undefined : id })
  function apply(value: string, next: Market) {
    ask(false)
    go(path, {
      site: site.workspaceId,
      term: value === site.domain ? undefined : value,
      ...regionParams(next),
      kwLocation: next.location ?? undefined,
      zeit: search.zeit,
      doTab: search.doTab,
    })
  }
  const empty =
    !shared.loading && !shared.failed && Object.values(shared.states).every((s) => s.state === 'missing')
  return (
    <div className="stack dv">
      <PageHeader
        title={t('domainOverview')}
        tabs={{
          label: t('dvTabs'),
          items: [
            { id: 'overview', label: t('dvTabOverview') },
            { id: 'opportunities', label: t('dvTabOpportunities') },
            { id: 'rankings', label: t('dvTabRankings') },
            { id: 'market', label: t('dvTabMarket') },
            { id: 'history', label: t('dvTabHistory') },
          ],
          selected: tab,
          change: (id) => go(path, tabSearch(id)),
          href: (id) => href(path, tabSearch(id)),
          // Tabs fold behind "More" before the title would leave the row.
          more: t('more'),
        }}
        actions={
          <>
            <Button
              icon="globe"
              className="dv-domain"
              title={t('dvOtherDomain') + ' · ' + [market.market, market.language].join(' · ')}
              onClick={() => ask(true)}
            >
              <bdi>{target}</bdi>
            </Button>
            {/* The empty state carries its own fetch button. */}
            {!empty && shared.canBuy && (shared.busy || shared.due.length > 0) && (
              <Button
                variant="primary"
                icon={shared.busy ? 'loading' : 'refresh'}
                disabled={shared.busy}
                title={t('dvRefreshInfo')}
                aria-label={
                  shared.busy ? t('dvRunning') : t('dvRefresh') + ' · ' + euro(shared.dueCents, locale)
                }
                onClick={shared.buyAll}
              >
                {/* The price alone keeps every tab and the title in the row. */}
                {shared.busy ? t('dvRunning') : euro(shared.dueCents, locale)}
              </Button>
            )}
          </>
        }
      />
      {shared.failed ? (
        <LoadProblem error={shared.failed} retry={() => location.reload()} />
      ) : shared.loading ? (
        <div className="dv-loading" aria-busy="true" />
      ) : empty ? (
        <Empty shared={shared} />
      ) : (
        <div className="dv-body" key={tab}>
          {tab === 'overview' && <OverviewTab shared={shared} />}
          {tab === 'opportunities' && <OpportunitiesTab shared={shared} />}
          {tab === 'rankings' && <RankingsTab shared={shared} />}
          {tab === 'market' && <MarketTab shared={shared} />}
          {tab === 'history' && <HistoryTab shared={shared} />}
          <Stands shared={shared} />
        </div>
      )}
      {!shared.loading && !shared.failed && <Sources domain={target} market={market} />}
      {asking && <DomainDialog domain={target} market={market} apply={apply} close={() => ask(false)} />}
      {shared.order && (
        <BuyDialog key={shared.order.map((l) => l.module + (l.rival ?? '')).join()} shared={shared} />
      )}
    </div>
  )
}

// Nothing saved for this domain and market: what a first fetch brings and costs.
function Empty({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  return (
    <>
      {shared.own && (
        <Row>
          <Measured shared={shared} span={12} alone />
        </Row>
      )}
      <section className="panel dv-empty">
        <Ghost heights={[30, 48, 40, 62, 55, 74, 66, 82, 70, 90, 78, 96]} wide />
        <h2>{t('dvEmptyTitle', { domain: shared.domain })}</h2>
        <p className="sub">{t('dvEmptyLead')}</p>
        {shared.canBuy && shared.due.length > 0 ? (
          <Button variant="primary" icon="download" disabled={shared.busy} onClick={shared.buyAll}>
            {shared.busy ? t('dvRunning') : t('dvFetchAll') + ' · ' + euro(shared.dueCents, locale)}
          </Button>
        ) : (
          <p className="sub">{t('dvNoBuy')}</p>
        )}
      </section>
    </>
  )
}

export function DomainOverview() {
  const { site, t } = usePage()
  const settings = useSiteOptions()
  return (
    <ResultPanel query={settings}>
      {(value) =>
        value.workspaceId === site.workspaceId ? (
          <View key={site.workspaceId + ':' + site.accessRevision} settings={value} />
        ) : (
          <Notice title={t('wrongTarget')} tone="amber" />
        )
      }
    </ResultPanel>
  )
}
