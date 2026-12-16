import { useState } from 'react'
import { Button, Field, Heading, Notice, Panel, Select, Tabs } from '@crawlfoundry/ui'
import { Market, comparisonLimit } from '@crawlfoundry/contracts/keywords'
import { sameMarket } from '@crawlfoundry/contracts/documents'
import type { Settings } from '@crawlfoundry/contracts/settings'
import { RequestError } from './api.ts'
import { usePage, type Search } from './context.ts'
import { candidate, comparisonQuery, matchesComparison, overlaps } from './domains-data.ts'
import { Pages } from './documents.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import { periodStart } from './period.ts'
import { regionParams } from './keyword-research-opportunities.ts'
import { DomainRankings } from './domain-overview-rankings.tsx'
import { DomainSources } from './domain-overview-sources.tsx'
import { LinkGroups, LocalLinks } from './domain-overview-links.tsx'
import { linkProfile } from './domain-overview-data.ts'
import { MarketPicker, useGlobalLink } from './market-picker.tsx'
import { MarketLinkSummary } from './backlinks-market.tsx'
import { ImportedDomain, type DomainView } from './domain-overview-import.tsx'
import { MarketSeriesPanel } from './market-series.tsx'
import { DomainReports, LinkReports } from './market-report.tsx'

function DomainForm({
  domain,
  market,
  apply,
}: {
  domain: string
  market: Market
  apply: (domain: string, market: Market) => void
}) {
  const { t, site, locale } = usePage()
  const [text, setText] = useState(domain)
  const [selection, select] = useState(market)
  const [invalid, warn] = useState(false)
  const countries = new Intl.DisplayNames(locale, { type: 'region' })
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const markets = Market.shape.market.options.flatMap((market) =>
    Market.shape.language.options.map((language) => ({
      market,
      language,
      value: market + '-' + language,
      label: [countries.of(market), languages.of(language)].join(' · '),
    })),
  )
  const target = candidate(text, []).domain
  return (
    <div className="stack compact">
      <Panel className="feature-search">
        <form
          className="do-search"
          role="search"
          onSubmit={(event) => {
            event.preventDefault()
            if (!target) {
              warn(true)
              event.currentTarget.querySelector('input')?.focus()
              return
            }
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
          <Button type="submit" variant="primary">
            {t('dmAnalyze')}
          </Button>
        </form>
      </Panel>
      {invalid && <Notice alert title={t('domainHint')} tone="amber" />}
      <div className="feature-row split sub do-caption">
        <span>
          {t('doLocal')}
          {market.location && ' · ' + market.location}
        </span>
        {domain !== site.domain && (
          <Button variant="link" onClick={() => apply(site.domain, market)}>
            {t('doOwn', { domain: site.domain })}
          </Button>
        )}
      </div>
    </div>
  )
}

type Target = { domain: string; market: Market; apply: (domain: string, market: Market) => void }

function Measurements({
  domain,
  market,
  apply,
  view,
  more,
}: Target & {
  view: Exclude<DomainView, 'history' | 'links'>
  more: (filter?: string) => void
}) {
  const { site, client, t, search, go, path, openSite } = usePage()
  const own = domain === site.domain
  const page = Math.min(search.page ?? 1, 5000)
  const domains = own ? [] : [domain]
  const zeit = search.zeit ?? '30'
  const input = comparisonQuery(market, domains, page, periodStart(zeit))
  const results = useSiteQuery(['comparison', input], async (signal) => {
    const data = await client.compare(input, signal)
    if (!matchesComparison(data, site, domains, input.since)) throw new RequestError('proxy')
    return data
  })
  const query = { ...regionParams(market), kwLocation: market.location ?? undefined, zeit }
  return (
    <>
      <ResultPanel query={results}>
        {(data) => (
          <>
            {(data.total > comparisonLimit || page > 1) && (
              <div className="feature-row split">
                <span className="sub">
                  {data.rows.length
                    ? t('dmSlice', {
                        from: (page - 1) * comparisonLimit + 1,
                        to: (page - 1) * comparisonLimit + data.rows.length,
                        total: data.total,
                      })
                    : t('docEmptyFilter')}
                </span>
                <Pages
                  page={page}
                  total={data.total}
                  limit={comparisonLimit}
                  change={(page) => go(path, { ...search, page })}
                />
              </div>
            )}
            {data.rows.length ? (
              <DomainRankings
                data={data}
                view={view}
                market={market}
                more={more}
                analyze={(value) => apply(value, market)}
              />
            ) : (
              <Notice
                title={t('dmEmpty')}
                description={t('dmEmptyHelp')}
                icon="search"
                action={
                  <Button
                    icon={view === 'rankings' ? 'trend' : 'book'}
                    onClick={() =>
                      openSite(site, view === 'rankings' ? '/rankings' : '/datenbank', query)
                    }
                  >
                    {t(view === 'rankings' ? 'doManage' : 'ovAllKeywords')}
                  </Button>
                }
              />
            )}
          </>
        )}
      </ResultPanel>

      {!own && view === 'overview' && <p className="sub">{t('doExternal', { domain })}</p>}
    </>
  )
}

function Analysis({ domain, market, apply }: Target) {
  const { site, t, search, go, path, openSite } = usePage()
  const own = domain === site.domain
  const nested = !own && overlaps(domain, [site.domain])
  const keywords = site.modules?.includes('keywords')
  const links = site.modules?.includes('backlinks')
  const query = {
    ...regionParams(market),
    kwLocation: market.location ?? undefined,
    zeit: search.zeit ?? '30',
    marketDoc: search.marketDoc,
    linkDoc: search.linkDoc,
    term: own ? undefined : domain,
  }
  function change(id: DomainView, filter?: string) {
    const views = {
      overview: undefined,
      rankings: 'daten',
      opportunities: 'chancen',
      pages: 'seiten',
      history: 'history',
      links: 'links',
    } as const
    go(path, {
      ...search,
      ansicht: views[id],
      filter,
      status: undefined,
      kwPage: undefined,
      reportDoc: undefined,
      modul: undefined,
    })
  }
  function more(filter?: string) {
    if (filter === 'opportunities') change('opportunities')
    else if (filter === 'paid') go(path, { ...search, ansicht: 'daten', status: 'paid', filter: 'hits' })
    else change('rankings', filter)
  }
  const linkView = () => openSite(site, '/backlinks', { ...query, term: domain, ansicht: 'links' })
  // A saved choice belongs to one domain, market and period. A receipt link selects anew.
  const reportScope = JSON.stringify([domain, market, query.zeit, search.reportDoc])
  const selected = !!search.marketDoc && !!keywords
  const available = !!keywords && (selected || !nested)
  const items: { id: DomainView; label: string }[] = [{ id: 'overview', label: t('overviewTab') }]
  if (available)
    items.push(
      { id: 'opportunities', label: t('doOpportunityTab') },
      { id: 'rankings', label: t('rankings') },
      { id: 'pages', label: t('doPageTab') },
    )
  if (links) items.push({ id: 'links', label: t('backlinks') })
  if (selected) items.push({ id: 'history', label: t('doHistory') })
  const view =
    links && search.ansicht === 'links'
      ? 'links'
      : selected && search.ansicht === 'history'
        ? 'history'
        : available && search.ansicht === 'daten'
          ? 'rankings'
          : available && search.ansicht === 'chancen'
            ? 'opportunities'
            : available && search.ansicht === 'seiten'
              ? 'pages'
              : 'overview'
  return (
    <>
      <div className="feature-row split do-title">
        <h2>
          <bdi>{domain}</bdi>
        </h2>
        <div className="feature-row">
          <MarketSeriesPanel domain={domain} market={market} />
          {(!nested || search.marketDoc) && (
            <Button
              icon="layers"
              onClick={() => openSite(site, '/domains', { ...query, rivals: search.rivals })}
            >
              {t('competition')}
            </Button>
          )}
        </div>
      </div>
      {items.length > 1 && (
        <Tabs label={t('domainOverview')} selected={view} items={items} change={change} />
      )}
      {view === 'links' ? (
        <>
          <MarketPicker kind="marketLinks" domain={domain} market={market}>
            {(linkSnapshot, prior) =>
              linkSnapshot ? (
                <>
                  <MarketLinkSummary
                    snapshot={linkSnapshot}
                    market={market}
                    previous={prior}
                    open={linkView}
                  />
                  <LinkGroups profile={linkProfile(linkSnapshot)} />
                </>
              ) : own ? (
                <LocalLinks market={market} />
              ) : (
                <Notice
                  title={t('doNoMarketLinks')}
                  action={<Button onClick={linkView}>{t('ovAllLinks')}</Button>}
                />
              )
            }
          </MarketPicker>
          <LinkReports
            key={reportScope}
            domain={domain}
            market={market}
            analyze={(value) => apply(value, market)}
          />
        </>
      ) : (
        <>
          <MarketPicker kind="domainSnapshot" domain={domain} market={market}>
            {(snapshot, previous) =>
              snapshot ? (
                <ImportedDomain
                  key={search.marketDoc}
                  snapshot={snapshot}
                  previous={previous}
                  view={view}
                  more={more}
                />
              ) : (
                <>
                  {!keywords ? (
                    <Notice title={t('dmUnavailable')} description={t('dmBlocked')} />
                  ) : nested ? (
                    <Notice title={t('doNeedsSnapshot')} description={t('doOverlap')} />
                  ) : (
                    <Measurements
                      domain={domain}
                      market={market}
                      apply={apply}
                      view={view === 'history' ? 'overview' : view}
                      more={more}
                    />
                  )}
                  {own && view === 'overview' && <DomainSources market={market} />}
                </>
              )
            }
          </MarketPicker>
          {keywords && (view === 'overview' || view === 'pages') && (
            <DomainReports
              key={reportScope}
              domain={domain}
              market={market}
              view={view}
              pages={!available}
              more={available ? more : undefined}
              analyze={(value) => apply(value, market)}
            />
          )}
        </>
      )}
    </>
  )
}

function Workspace({ settings }: { settings: Settings }) {
  const { site, search, go, path, t } = usePage()
  const { domain } = candidate(search.term ?? site.domain, [])
  const market: Market = {
    market: search.kwMarket ?? settings.market,
    language: search.kwLanguage ?? settings.language,
    device: search.kwDevice ?? 'desktop',
    engine: 'google',
    location: search.kwLocation ?? null,
  }
  const globalLink = useGlobalLink(domain, market)
  function apply(value: string, next: Market) {
    const same = domain === value && sameMarket(market, next)
    const query: Search = {
      site: site.workspaceId,
      term: value === site.domain ? undefined : value,
      ...regionParams(next),
      kwLocation: next.location ?? undefined,
      zeit: search.zeit,
      marketDoc: same ? search.marketDoc : undefined,
      linkDoc: same ? search.linkDoc : domain === value ? globalLink : undefined,
      rivals: domain === value ? search.rivals : undefined,
      ansicht: search.ansicht === 'links' ? 'links' : undefined,
    }
    go(path, query)
  }
  return (
    <>
      <DomainForm
        key={[
          site.workspaceId,
          domain,
          market.market,
          market.language,
          market.device,
          market.location,
        ].join('/')}
        domain={domain ?? ''}
        market={market}
        apply={apply}
      />
      {!domain ? (
        <Notice tone="amber" title={t('domainHint')} />
      ) : (
        <Analysis domain={domain} market={market} apply={apply} />
      )}
    </>
  )
}

export function DomainOverview() {
  const { site, t } = usePage()
  const settings = useSiteOptions()
  return (
    <div className="stack ov-board do-view">
      <Heading title={t('domainOverview')} subtitle={t('doIntro')} />
      <ResultPanel query={settings}>
        {(value) =>
          value.workspaceId === site.workspaceId ? (
            <Workspace key={site.workspaceId + ':' + site.accessRevision} settings={value} />
          ) : (
            <Notice title={t('wrongTarget')} tone="amber" />
          )
        }
      </ResultPanel>
    </div>
  )
}
