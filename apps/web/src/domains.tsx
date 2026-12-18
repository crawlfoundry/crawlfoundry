import { useRef, useState, type RefObject } from 'react'
import { Badge, Button, Dialog, Field, PageHeader, Icon, Notice, Panel, Select } from '@crawlfoundry/ui'
import { Market, comparisonLimit, rivalLimit } from '@crawlfoundry/contracts/keywords'
import { sameMarket } from '@crawlfoundry/contracts/documents'
import type { Settings } from '@crawlfoundry/contracts/settings'
import { RequestError, errorLabel } from './api.ts'
import { usePage, type Search } from './context.ts'
import { periodStart } from './period.ts'
import { Library, Pages, RemoveDocument, useDocument, useDocuments } from './documents.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import { MarketFields } from './keyword-dialogs.tsx'
import { regionParams } from './keyword-region.ts'
import { candidate, comparisonQuery, matchesComparison, overlaps } from './domains-data.ts'
import { DomainEditor, DomainPicker, type Draft, type Entry } from './domains-editor.tsx'
import { DomainExamples } from './domains-examples.tsx'
import { Discover } from './domains-suggestions.tsx'
import { DirectComparison } from './domains-comparison.tsx'
import { DomainResults, useResultFilters } from './domains-results.tsx'
import { MarketPicker } from './market-picker.tsx'
import { MarketComparison } from './domains-snapshot.tsx'
import { comparisonGroup } from './domains-rival-data.ts'
import { DomainTrend } from './domains-trend.tsx'
import { CompetitorPool, usePoolMembers } from './competitor-pool.tsx'
import { CompetitorAnalysisPage } from './competitors.tsx'

export function MarketDialog({
  initial,
  close,
  apply,
}: {
  initial: Market
  close: () => void
  apply: (value: Market) => void
}) {
  const { t } = usePage()
  const [values, set] = useState(initial)
  const parsed = Market.safeParse(values)
  return (
    <Dialog title={t('dmSettings')} close={close} closeLabel={t('close')}>
      <div className="stack">
        <MarketFields
          value={values}
          change={(next) => set(next.market === values.market ? next : { ...next, location: null })}
        />
        {!parsed.success && <Notice tone="amber" title={t('invalid')} />}
        <div className="actions">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button
            variant="primary"
            disabled={!parsed.success}
            onClick={() => {
              if (parsed.success) apply(parsed.data)
            }}
          >
            {t('docContinue')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

function Saved() {
  const { t, site, openSite } = usePage()
  return (
    <Library
      kind="competitor"
      title={t('dmStored')}
      open={(entry) => openSite(site, '/domains', { entry })}
      empty={<Notice title={t('docNoData')} icon="bookmark" />}
    />
  )
}

type Selections = Map<string, Pick<Search, 'marketDoc' | 'linkDoc'>>

function ComparisonView({
  market,
  selections,
  record,
  edit,
  editing,
}: {
  market: Market
  selections: RefObject<Selections>
  record: Entry | undefined
  edit: (draft: Draft) => void
  editing: boolean
}) {
  const { site, t, locale, client, openSite, sample, search: route, go: navigate } = usePage()
  const zeit = route.zeit ?? '30'
  const since = periodStart(zeit)
  const target =
    route.term && route.term !== site.domain
      ? candidate(route.term, route.marketDoc || route.rivals !== undefined ? [] : [site.domain])
      : undefined
  const basis = target?.domain ?? (!route.term && record ? record.body.domain : site.domain)
  const own = overlaps(basis, [site.domain]) ? basis : site.domain
  const firstDomain = record?.body.domain ?? (basis === own ? undefined : basis)
  // Keep the two document IDs together only within their exact selection.
  const key = (domain: string, value: Market) =>
    JSON.stringify([
      domain,
      value.engine,
      value.market,
      value.language,
      value.device,
      value.location,
      zeit,
    ])
  const current = { marketDoc: route.marketDoc, linkDoc: route.linkDoc }
  const [selecting, select] = useState(false)
  const [picking, pick] = useState(false)
  const [text, set] = useState('')
  const [submitted, touch] = useState(false)
  const search = useRef<HTMLFormElement>(null)
  const [manual, setManual] = useState(firstDomain ? [firstDomain] : [])
  const linked =
    route.rivals !== undefined ? (route.rivals ? comparisonGroup(route.rivals, site.domain) : []) : null
  const group = record && !linked?.includes(record.body.domain) ? null : linked
  const domains = group ?? manual
  const overview = (domain: string) =>
    openSite(site, '/domain', {
      ...regionParams(market),
      kwLocation: market.location ?? undefined,
      zeit,
      term: domain === site.domain ? undefined : domain,
      rivals: domains.join(','),
      ...(domain === basis ? current : selections.current.get(key(domain, market))),
    })
  const [focused, focus] = useState(domains.includes(basis) ? basis : domains[0])
  const [position, move] = useState({ since, page: group ? Math.min(route.page ?? 1, 5000) : 1 })
  const page = position.since === since ? position.page : 1
  const go = (page: number) => move({ since, page })
  const tracking = !route.marketDoc && route.origin === 'tracking' ? { depth: route.rnDepth } : undefined
  const input = comparisonQuery(market, domains, page, since, tracking)
  const result = useSiteQuery(
    ['comparison', input],
    async (signal) => {
      const data = await client.compare(input, signal)
      if (!matchesComparison(data, site, domains, since, tracking)) throw new RequestError('proxy')
      return data
    },
    !route.marketDoc,
  )
  const saved = useDocuments('competitor')
  const members = usePoolMembers()
  const [poolProblem, setPoolProblem] = useState<unknown>()
  const active = focused && domains.includes(focused) ? focused : domains[0]
  const filters = useResultFilters(JSON.stringify([input, active]))
  const targets = [site.domain, ...domains]
  const sources = targets.includes(basis) ? targets : [basis, ...targets]
  function changeSource(domain: string, next: Market, rivals = domains) {
    selections.current.set(key(basis, market), current)
    const stored = selections.current.get(key(domain, next))
    openSite(site, '/domains', {
      ...route,
      ...regionParams(next),
      kwLocation: next.location ?? undefined,
      term: domain === site.domain && !record ? undefined : domain,
      rivals: rivals.join(','),
      marketDoc: stored?.marketDoc,
      linkDoc: stored?.linkDoc,
      page: undefined,
    })
  }
  const { domain, error } = candidate(text, targets)
  const canAdd = domains.length < rivalLimit
  const canPick =
    canAdd &&
    active &&
    saved.isSuccess &&
    saved.data.workspaceId === site.workspaceId &&
    saved.data.total > (record ? 1 : 0)
  function choose(next: string[]) {
    if (!group) return setManual(next)
    const rivals = next.join(',')
    if (rivals && !comparisonGroup(rivals, site.domain)) return
    navigate('/domains', { ...route, rivals, page: next.length && page > 1 ? page : undefined }, true)
  }
  const add = (value: string) => {
    if (!canAdd || overlaps(value, targets)) return
    choose([...domains, value])
    focus(value)
    set('')
    touch(false)
  }
  const remove = (value: string) => {
    const rest = domains.filter((v) => v !== value)
    if (value === basis) changeSource(site.domain, market, rest)
    else choose(rest)
    if (value === active) focus(rest[0])
    if (!rest.length) go(1)
  }
  const device = t(market.device === 'mobile' ? 'kwMobile' : 'kwDesktop')
  const region = new Intl.DisplayNames(locale, { type: 'region' }).of(market.market)
  const language = new Intl.DisplayNames(locale, { type: 'language' }).of(market.language)
  const marketLabel = [region, language, market.location, market.device === 'mobile' ? device : null]
    .filter(Boolean)
    .join(' · ')
  const dialog = editing || selecting
  return (
    <>
      <div className="stack compact">
        <Panel className="query-box dm-search">
          <form
            ref={search}
            className="stack compact"
            onSubmit={(event) => {
              event.preventDefault()
              if (domain) add(domain)
              else {
                touch(true)
                search.current?.querySelector('input')?.focus()
              }
            }}
          >
            {canAdd && (
              <Field
                value={text}
                label={t(active ? 'dmMore' : 'dmInput')}
                change={set}
                autoComplete="off"
              />
            )}
            {(text.trim() || submitted) && error && <Notice title={t(error)} tone="amber" />}
            {!active && !text && !submitted && target?.error && (
              <Notice title={t(target.error)} tone="amber" />
            )}
            {active && (
              <div className="feature-row dm-chips" role="group" aria-label={t('dmResult')}>
                {domains.map((name) => (
                  <span className="dm-chip" key={name}>
                    <Button
                      variant="ghost"
                      aria-label={t('dmFocus', { domain: name })}
                      active={name === active}
                      aria-pressed={name === active}
                      onClick={() => focus(name)}
                    >
                      {name}
                    </Button>
                    {record?.body.domain !== name && (
                      <Button
                        variant="ghost"
                        icon="close"
                        aria-label={t('dmRemove', { domain: name })}
                        onClick={() => remove(name)}
                      />
                    )}
                  </span>
                ))}
              </div>
            )}
            <div className="feature-row dm-controls">
              {canPick && (
                <Button icon="bookmark" variant="link" onClick={() => pick(true)}>
                  {t('dmPick')}
                </Button>
              )}
              <Button
                className="dm-market"
                aria-label={t('dmSettings') + ' · ' + marketLabel}
                onClick={() => select(true)}
              >
                {marketLabel}
                <Icon name="expand" />
              </Button>
              {canAdd && (
                <Button
                  type="submit"
                  variant={dialog || active ? 'plain' : 'primary'}
                  disabled={!!(text.trim() || active) && !domain}
                >
                  {t(active ? 'dmAdd' : 'dmAnalyze')}
                  {!active && <span aria-hidden="true">· {t('dmFree')}</span>}
                </Button>
              )}
            </div>
          </form>
        </Panel>
        <div className="feature-row split sub dm-note">
          <span>
            {t(route.marketDoc ? 'dmImported' : 'dmLocal')} {t('dmLimit', { count: rivalLimit })}
          </span>
          {active && <span>Google · {device}</span>}
          {tracking && (
            <>
              <span>
                {t('dmTracked')} {tracking.depth && t('rnDepthValue', { n: tracking.depth })}
              </span>
              <Button
                variant="link"
                onClick={() => {
                  go(1)
                  openSite(site, '/domains', { ...route, origin: undefined, rnDepth: undefined })
                }}
              >
                {t('dmAllTerms')}
              </Button>
            </>
          )}
        </div>
      </div>
      {active && (
        <div className="feature-row split dm-heading">
          <h2>{t('dmSummary', { own, domain: active })}</h2>
          <div className="feature-row">
            <Button icon="search" onClick={() => overview(active)}>
              {t('domainOverview')}
            </Button>
            {members.hosts.has(active) ? (
              <Button icon="check" disabled>
                {t('cpSaved')}
              </Button>
            ) : (
              members.canManage &&
              !members.full && (
                <Button
                  icon="plus"
                  onClick={() => {
                    setPoolProblem(undefined)
                    members.confirm(active, 'analysis').catch(setPoolProblem)
                  }}
                >
                  {t('cpSave')}
                </Button>
              )
            )}
            {site.canStart && record?.body.domain !== active && (
              <Button icon="bookmark" onClick={() => edit({ domain: active, market: market.market })}>
                {t('dmSave')}
              </Button>
            )}
          </div>
        </div>
      )}
      {sources.length > 1 && (
        <div className="stack compact mk-picker">
          <div className="feature-row">
            <strong>{t('dmDataTarget')}</strong>
            <Select
              label={t('dmDataTarget')}
              value={basis}
              options={sources.map((value) => ({ value, label: value }))}
              change={(name) => changeSource(name, market)}
            />
          </div>
          <span className="sub">{t('dmDataHint')}</span>
        </div>
      )}
      <MarketPicker kind="domainSnapshot" domain={basis} market={market}>
        {(snapshot, previous) =>
          snapshot ? (
            <MarketComparison
              key={route.marketDoc}
              snapshot={snapshot}
              previous={previous}
              own={own}
              rivals={domains}
              active={active}
              focus={focus}
              add={add}
              overview={() => overview(basis)}
            />
          ) : (
            <ResultPanel query={result}>
              {(data) => {
                const first = (page - 1) * comparisonLimit
                const showExample =
                  sample &&
                  zeit === '30' &&
                  !route.term &&
                  !active &&
                  !data.total &&
                  !data.suggestions.length &&
                  page === 1 &&
                  saved.data?.total === 0 &&
                  saved.data.workspaceId === site.workspaceId &&
                  !saved.isError &&
                  market.market === 'DE' &&
                  market.language === 'de' &&
                  market.device === 'desktop' &&
                  !market.location
                const pages = (
                  <Pages page={page} change={go} limit={comparisonLimit} total={data.total} />
                )
                return (
                  <>
                    {data.total > comparisonLimit || page > 1 ? (
                      <div className="feature-row split">
                        <span className="sub">
                          {data.rows.length
                            ? t('dmSlice', {
                                from: first + 1,
                                to: first + data.rows.length,
                                total: data.total,
                              })
                            : t('docEmptyFilter')}
                        </span>
                        {pages}
                      </div>
                    ) : null}
                    {showExample ? (
                      <DomainExamples
                        insert={(value) => {
                          set(value)
                          requestAnimationFrame(() => search.current?.querySelector('input')?.focus())
                        }}
                      />
                    ) : !data.total && page === 1 ? (
                      <Notice
                        title={t('dmEmpty')}
                        description={t('dmEmptyPeriod')}
                        icon="search"
                        action={
                          <div className="feature-row">
                            {zeit !== '480' && (
                              <Button
                                onClick={() => openSite(site, '/domains', { ...route, zeit: '480' })}
                              >
                                {t('dmExpandPeriod')}
                              </Button>
                            )}
                            <Button
                              icon="book"
                              onClick={() =>
                                openSite(site, '/datenbank', { ...regionParams(market), zeit })
                              }
                            >
                              {t('kwView')}
                            </Button>
                          </div>
                        }
                      />
                    ) : active && data.rows.length > 0 ? (
                      <>
                        <DirectComparison
                          key={JSON.stringify(data.domains)}
                          data={data}
                          active={active}
                          focus={focus}
                        />
                        <DomainResults
                          key={[active, page, since].join(':')}
                          filters={filters}
                          data={data}
                          rival={data.domains.indexOf(active)}
                          market={market}
                        />
                      </>
                    ) : null}
                    {canAdd && data.rows.length > 0 && (
                      <Discover data={data} targets={targets} add={add} />
                    )}
                    {active && data.total > comparisonLimit && pages}
                  </>
                )
              }}
            </ResultPanel>
          )
        }
      </MarketPicker>
      {poolProblem !== undefined && (
        <Notice
          alert
          tone="red"
          title={t(errorLabel(poolProblem))}
          action={<Button onClick={() => setPoolProblem(undefined)}>{t('close')}</Button>}
        />
      )}
      {active && <DomainTrend own={site.domain} rivals={domains} market={market} />}
      <CompetitorPool source="analysis" compare={canAdd ? (host) => add(host) : undefined} />
      {!record && (
        <ResultPanel query={saved}>
          {({ total, workspaceId }) =>
            workspaceId !== site.workspaceId ? (
              <Notice tone="amber" title={t('wrongTarget')} />
            ) : total > 0 ? (
              <Saved />
            ) : null
          }
        </ResultPanel>
      )}
      {canPick && picking && (
        <DomainPicker targets={targets} market={market.market} add={add} close={() => pick(false)} />
      )}
      {selecting && (
        <MarketDialog
          initial={market}
          close={() => select(false)}
          apply={(value) => {
            select(false)
            go(1)
            if (!sameMarket(market, value)) changeSource(basis, value)
          }}
        />
      )}
    </>
  )
}

function Workspace({ settings, record }: { settings: Settings; record?: Entry }) {
  const { site, t, openSite, search } = usePage()
  const selections = useRef<Selections>(new Map())
  const [draft, edit] = useState<Draft>()
  const enabled = site.modules?.includes('keywords')
  const market = record?.body.market ?? search.kwMarket ?? settings.market
  const initial: Market = {
    market: search.kwMarket ?? market,
    language: search.kwLanguage ?? settings.language,
    device: search.kwDevice ?? 'desktop',
    engine: 'google',
    location: search.kwLocation ?? null,
  }
  const back = () => openSite(site, '/domains')
  return (
    <>
      {record && (
        <Panel
          title={record.body.domain}
          className="dm-detail"
          tools={
            <div className="feature-row">
              <Badge>{market}</Badge>
              {site.canStart && (
                <Button
                  variant="ghost"
                  icon="edit"
                  onClick={() => edit({ record, market, domain: record.body.domain })}
                >
                  {t('docEdit')}
                </Button>
              )}
              <RemoveDocument record={record} done={back} />
            </div>
          }
        >
          {record.body.note && <p className="feature-pad">{record.body.note}</p>}
        </Panel>
      )}
      {!enabled ? (
        <>
          <Notice
            title={t('dmUnavailable')}
            description={t('dmBlocked')}
            icon="offline"
            action={
              !record &&
              site.canStart && (
                <Button
                  icon="plus"
                  variant={draft ? 'plain' : 'primary'}
                  onClick={() => edit({ market, domain: '' })}
                >
                  {t('dmSave')}
                </Button>
              )
            }
          />
          {!record && <Saved />}
        </>
      ) : record && overlaps(record.body.domain, [site.domain]) ? (
        <Notice tone="amber" title={t('dmDuplicate')} />
      ) : (
        <ComparisonView
          key={record?.body.domain ?? search.term}
          selections={selections}
          market={initial}
          record={record}
          editing={!!draft}
          edit={edit}
        />
      )}
      {draft && site.canStart && <DomainEditor draft={draft} close={() => edit(undefined)} />}
    </>
  )
}

export function Domains() {
  const { site, t, search, openSite } = usePage()
  const settings = useSiteOptions()
  const record = useDocument('competitor', search.entry)
  // The analysis of the pool. Older links to one saved domain, a direct
  // comparison or a market report keep the earlier view.
  const legacy = !!(search.entry || search.term || search.rivals || search.marketDoc)
  if (!legacy)
    return (
      <ResultPanel query={settings}>
        {(value) =>
          value.workspaceId !== site.workspaceId ? (
            <Notice title={t('wrongTarget')} tone="amber" />
          ) : (
            <CompetitorAnalysisPage
              key={site.workspaceId + ':' + site.accessRevision}
              settings={value}
            />
          )
        }
      </ResultPanel>
    )
  return (
    <div className="stack">
      <PageHeader
        title={t('competition')}
        actions={
          search.entry && (
            <Button icon="left" onClick={() => openSite(site, '/domains')}>
              {t('docClose')}
            </Button>
          )
        }
      />
      <ResultPanel query={settings}>
        {(value) =>
          value.workspaceId !== site.workspaceId ? (
            <Notice title={t('wrongTarget')} tone="amber" />
          ) : search.entry ? (
            <ResultPanel query={record}>
              {(item) =>
                item.workspaceId === site.workspaceId && item.body.kind === 'competitor' ? (
                  <Workspace
                    key={site.accessRevision + ':' + item.id}
                    settings={value}
                    record={{ ...item, body: item.body }}
                  />
                ) : (
                  <Notice title={t('wrongTarget')} tone="amber" />
                )
              }
            </ResultPanel>
          ) : (
            <Workspace key={site.workspaceId + ':' + site.accessRevision} settings={value} />
          )
        }
      </ResultPanel>
    </div>
  )
}
