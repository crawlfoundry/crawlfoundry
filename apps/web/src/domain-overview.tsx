import { useState } from 'react'
import {
  Button,
  Dialog,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostList,
  GhostTable,
  Notice,
  PageHeader,
  Select,
  type EmptyPart,
  type EmptyStateKind,
} from '@crawlfoundry/ui'
import { LoadProblem } from './evidence.tsx'
import { Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { targetKey, targetText, type MarketTarget } from '@crawlfoundry/contracts/market-target'
import type { Settings } from '@crawlfoundry/contracts/settings'
import { usePage, type Search } from './context.ts'
import { TargetChip, TargetField, Whole } from './target-field.tsx'
import { TargetFetch } from './target-fetch.tsx'
import { readAgain, searchTarget, targetSearch, type TargetEntry } from './target-search.ts'
import { candidate } from './domains-data.ts'
import { BulkChecks } from './bulk-checks.tsx'
import { DomainWindow } from './domain-view-window.tsx'
import { MarketPicker } from './market-picker.tsx'
import { RivalGroup } from './domains-rival-group.tsx'
import { ImportedKeywords } from './domain-overview-transfer.tsx'
import { ResultPanel, useCommand } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import { regionParams } from './keyword-region.ts'
import { alreadySent, stoppedText } from './order-cancel.tsx'
import { euro } from './order-money.tsx'
import { shownOf, useShared, type Shared } from './domain-view-model.ts'
import { AsOf, SecondDomainOrder } from './domain-view-supplied.tsx'
import { blockNames, blocks, type PartSource } from '@crawlfoundry/contracts/domain-view'
import type { ModuleReason } from '@crawlfoundry/contracts/domain-profile'
import type { Cancellation } from '@crawlfoundry/contracts/cancellation'
import { freeLabel } from './failure-reasons.ts'
import { failureView } from './failure-view.ts'
import type { FailureFamily } from '@crawlfoundry/contracts/errors'
import type { Label } from './messages.ts'
import { BuyDialog } from './domain-view-buy.tsx'
import { Measured, OverviewTab } from './domain-view-overview.tsx'
import { OpportunitiesTab } from './domain-view-opportunities.tsx'
import { Row, blockLabel, useStateText } from './domain-view-parts.tsx'
import { useLocked, useProviderBlock } from './empty-state-owner.tsx'
import { blockNote, fetchBlock, ofSelection } from './fetch-block.ts'
import { MarketSeriesPanel } from './market-series.tsx'
import { formatDay } from './analytics-labels.ts'
import { RankingsTab } from './domain-view-rankings.tsx'
import { MarketTab } from './domain-view-market.tsx'
import { HistoryTab } from './domain-view-history.tsx'

// The domain overview: one domain in one market from the domain profile, own
// or foreign. Tabs are addresses, the period comes from the head and every
// purchase is confirmed with its itemized price first.

type Tab = 'overview' | NonNullable<Search['doTab']>
const spans: Record<string, number> = { '7': 7, '30': 30, '90': 90, '180': 180, '365': 365, '480': 480 }

function DomainDialog({
  domain,
  part,
  market,
  apply,
  close,
}: {
  domain: string
  part: MarketTarget | undefined
  market: Market
  apply: (domain: string, part: MarketTarget | undefined, market: Market) => void
  close: () => void
}) {
  const { t, site, locale } = usePage()
  const [entry, setEntry] = useState<TargetEntry>({
    text: targetText(domain, part),
    scope: part?.scope,
  })
  const [selection, select] = useState(market)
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
  const read = readAgain(entry, domain, part)
  const home = marketDomain(site.domain)
  return (
    <Dialog title={t('dvOtherDomain')} close={close} closeLabel={t('close')}>
      <form
        className="dv-domain-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (read && !read.refused) apply(read.domain, read.target, selection)
        }}
      >
        <TargetField value={entry} change={setEntry} />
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
        <div className="dv-buy-foot">
          {domain !== home && (
            <Button variant="link" onClick={() => apply(home, undefined, selection)}>
              {t('doOwn', { domain: site.domain })}
            </Button>
          )}
          <span className="dv-grow" />
          <span className="dv-buy-actions">
            <Button onClick={close}>{t('cancel')}</Button>
            <Button type="submit" variant="primary" disabled={!read || read.refused}>
              {t('dmAnalyze')}
            </Button>
          </span>
        </div>
      </form>
    </Dialog>
  )
}

// Day and month only, so the head keeps every tab in its row.
const headDay = (at: number, locale: string) =>
  Number.isFinite(at)
    ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(at)
    : undefined
const canRenew = ({ canBuy, due }: Shared, foreign: Shared['supplied']) =>
  canBuy && due.length > 0 && !(foreign && !foreign.held)

// Title and tabs need no data, so the head stands while the settings load.
function useHead() {
  const { search, go, path, href, t } = usePage()
  const tab: Tab = search.doTab ?? 'overview'
  const tabSearch = (id: Tab): Search => ({
    ...search,
    marketDoc: undefined,
    doTab: id === 'overview' ? undefined : id,
    // The checks have pages of their own.
    ...((id === 'checks') !== (tab === 'checks') && { page: undefined }),
  })
  return {
    tab,
    title: t('domainOverview'),
    tabs: {
      label: t('dvTabs'),
      items: [
        { id: 'overview', label: t('dvTabOverview') },
        { id: 'opportunities', label: t('dvTabOpportunities') },
        { id: 'rankings', label: t('dvTabRankings') },
        { id: 'market', label: t('dvTabMarket') },
        { id: 'history', label: t('dvTabHistory') },
        { id: 'checks', label: t('dcTab') },
      ] satisfies { id: Tab; label: string }[],
      selected: tab,
      change: (id: Tab) => go(path, tabSearch(id)),
      href: (id: Tab) => href(path, tabSearch(id)),
      // Tabs fold behind "More" before the title would leave the row.
      more: t('more'),
    },
  }
}

function View({ settings }: { settings: Settings }) {
  const { site, search, t } = usePage()
  const head = useHead()
  const { domain } = candidate(search.term ?? site.domain, [])
  const target = marketDomain(domain ?? site.domain)
  const market: Market = {
    market: search.kwMarket ?? settings.market,
    language: search.kwLanguage ?? settings.language,
    device: search.kwDevice ?? 'desktop',
    engine: 'google',
    location: search.kwLocation ?? null,
  }
  // An explicit saved document must never silently turn into the latest profile.
  if (search.marketDoc && !search.doTab)
    return (
      <div className="stack">
        <PageHeader title={head.title} tabs={head.tabs} />
        <MarketPicker kind="domainSnapshot" domain={target} market={market}>
          {(snapshot, previous) =>
            snapshot ? (
              <div className="stack" key={search.marketDoc}>
                <RivalGroup data={snapshot} market={snapshot.market} />
                <ImportedKeywords snapshot={snapshot} previous={previous} />
              </div>
            ) : (
              <Notice title={t('mkUnavailable')} />
            )
          }
        </MarketPicker>
      </div>
    )
  if (search.doTab === 'checks') return <BulkChecks title={head.title} tabs={head.tabs} />
  return <Profile target={target} market={market} />
}

function Profile({ target, market }: { target: string; market: Market }) {
  const { site, search, go, path, t, locale } = usePage()
  const head = useHead()
  const span = spans[search.zeit ?? '90'] ?? 90
  const part = searchTarget(search)
  const shared = useShared(target, market, span, part)
  const [asking, ask] = useState(false)
  const { tab } = head
  function apply(value: string, within: MarketTarget | undefined, next: Market) {
    ask(false)
    go(path, {
      site: site.workspaceId,
      term: marketDomain(value) === marketDomain(site.domain) ? undefined : value,
      ...targetSearch(within),
      ...regionParams(next),
      kwLocation: next.location ?? undefined,
      zeit: search.zeit,
      doTab: search.doTab,
    })
  }
  const { supplied } = shared
  const shown = shownOf(shared, tab === 'overview')
  // While the values of the other supplier are on display, their card offers the refresh.
  const foreign = supplied?.renews === 'seranking' && !shared.busy ? supplied : undefined
  const empty = !shared.loading && !shared.failed && !shared.fetched
  const stand = headDay(foreign ? foreign.at.seranking : Date.parse(shared.stand ?? ''), locale)
  // The head keeps its button in place, so changing the supplier moves nothing.
  const renewable = canRenew(shared, foreign)
  return (
    <div className="stack dv">
      <PageHeader
        title={head.title}
        tabs={head.tabs}
        actions={
          <>
            <Button
              className="dv-domain"
              title={[target, market.market, market.language].join(' · ') + ' · ' + t('dvOtherDomain')}
              onClick={() => ask(true)}
            >
              <bdi>{target}</bdi>
            </Button>
            <TargetChip
              domain={target}
              target={part}
              clear={() => go(path, { ...search, ...targetSearch(undefined), page: undefined })}
            />
            <MarketSeriesPanel domain={target} market={market} compact />
            {/* The empty state carries its own fetch button. The age of the
                data lives in the tooltip of this one button. */}
            {!empty && shared.aimed.used && <TargetFetch lists={shared.aimed} buy={shared.buyTarget} />}
            {!empty && !shared.aimed.used && (shared.busy || renewable) && (
              <Button
                variant="primary"
                icon={shared.busy ? 'loading' : 'refresh'}
                disabled={shared.busy || !!foreign}
                title={
                  shared.busy
                    ? t('dvRunningInfo')
                    : (stand ? t('dvStand', { date: stand }) + ' · ' : '') + t('dvRefreshInfo')
                }
                aria-label={
                  shared.busy
                    ? t('dvRunningFetch')
                    : t('dvRefresh') + ' · ' + euro(shared.dueCents, locale)
                }
                onClick={shared.buyAll}
              >
                {/* Short, so every tab and the title stay in the row. */}
                {shared.busy ? t('dvRunningShort') : euro(shared.dueCents, locale)}
              </Button>
            )}
            {!empty && !shared.aimed.used && !shared.busy && !renewable && stand && (
              <span className="dv-stand" title={t('dvStandCurrent')}>
                {t('dvStand', { date: stand })}
              </span>
            )}
          </>
        }
      />
      {shared.failed ? (
        <LoadProblem error={shared.failed} retry={() => location.reload()} />
      ) : shared.loading ? (
        <div className="dv-loading" aria-busy="true" />
      ) : empty ? (
        <Empty shared={shared} tab={tab} choose={() => ask(true)} />
      ) : (
        <DomainWindow shared={shown} key={tab + (part ? targetKey(part) : '')}>
          <div className="dv-body">
            {tab === 'overview' && <OverviewTab shared={shown} />}
            {tab === 'opportunities' && <OpportunitiesTab shared={shown} />}
            {tab === 'rankings' && <RankingsTab shared={shown} />}
            {tab === 'market' && <MarketTab shared={shown} />}
            {tab === 'history' && (
              <Whole on={!!part}>
                <HistoryTab shared={shown} />
              </Whole>
            )}
            {tab === 'overview' && <AsOf shared={shown} />}
          </div>
        </DomainWindow>
      )}
      {asking && (
        <DomainDialog
          domain={target}
          part={part}
          market={market}
          apply={apply}
          close={() => ask(false)}
        />
      )}
      {shared.order && (
        <BuyDialog key={shared.order.map((l) => l.module + (l.rival ?? '')).join()} shared={shared} />
      )}
    </div>
  )
}

const sourceLabel = {
  import: 'dvFromImport',
  website: 'dvFromWebsite',
  backlinks: 'dvFromBacklinks',
  competitors: 'dvFromCompetitors',
  keywordResearch: 'dvFromKeywordResearch',
  earlier: 'dvFromOverview',
} as const satisfies Record<PartSource, Label>

// Family of a stored failure reason until the reason enums carry it (ADR 0013, P6).
const reasonFamily = {
  busy: 'transient',
  late: 'transient',
  stalled: 'transient',
  balance: 'operator',
  account: 'operator',
  tariff: 'operator',
  rates: 'operator',
  rejected: 'user',
  unfunded: 'user',
  no_competitors: 'user',
  unreadable: 'internal',
  oversized: 'internal',
  undelivered: 'internal',
  expired: 'transient',
  revoked: 'user',
  declined: 'transient',
  unconfirmed: 'internal',
  unknown: 'internal',
} as const satisfies Record<ModuleReason, FailureFamily>

// The one step that makes a refused selection available.
function SelectionFix({ reason, choose }: { reason: keyof typeof blockNote; choose: () => void }) {
  const { t, go, path, search } = usePage()
  const [label, apply] =
    reason === 'device'
      ? (['dvUseDesktop', () => go(path, { ...search, kwDevice: undefined })] as const)
      : reason === 'area'
        ? (['dvUseCountry', () => go(path, { ...search, kwLocation: undefined })] as const)
        : (['dvOtherDomain', choose] as const)
  return (
    <Button variant="primary" onClick={apply}>
      {t(label)}
    </Button>
  )
}

// No own fetch for this domain and market yet. Every tab shows the same state
// before the shape of its own content: what is present, what a fetch brings
// and costs, and its progress or failure in place.
function Empty({ shared, tab, choose }: { shared: Shared; tab: Tab; choose: () => void }) {
  const { t, locale, site, client, formerConnect } = usePage()
  const [settled, setSettled] = useState<Cancellation[]>()
  const [sent, setSent] = useState(false)
  const { run, pending, problem } = useCommand('domain-view-open')
  const text = useStateText()
  const provider = useProviderBlock(shared.blocked, shared.refresh)
  // Saved parts open without a purchase, so nothing is missing then.
  const reason = shared.busy || shared.parts.length > 0 ? undefined : fetchBlock(shared)
  const lock = useLocked(reason === 'rights')
  const all = blockNames.filter((block) => block !== 'daily')
  const failed = all.find((block) => shared.status(block).state === 'failed')
  const ready = all.filter((block) => shared.status(block).state === 'ready')
  const present = new Map(shared.parts.map((p) => [p.block, p]))
  const state: EmptyStateKind = shared.busy
    ? 'running'
    : failed
      ? 'failed'
      : reason === 'rights' || (reason === 'provider' && !provider?.action)
        ? 'locked'
        : shared.parts.length > 0
          ? 'parts'
          : 'start'
  const parts: EmptyPart[] = all.map((block) => {
    const p = present.get(block)
    return {
      key: block,
      label: t(blockLabel[block]),
      ready: !!p,
      failed: block === failed,
      ...(p && {
        note: t('dvPresentPart', {
          part: t(blockLabel[block]),
          date: formatDay(p.date, locale),
          source: t(sourceLabel[p.source]),
        }),
      }),
    }
  })
  // The domain profile reports only the platform debit. A zero here does not
  // rule out a separate supplier invoice.
  const failedModules = failed
    ? shared.modules.filter(
        (m) => m.state === 'failed' && (blocks[failed] as readonly string[]).includes(m.module),
      )
    : []
  const sum = (pick: (m: (typeof failedModules)[number]) => number | null) =>
    failedModules.reduce<number | null>((total, m) => {
      const value = pick(m)
      return total === null || value === null ? null : total + value
    }, 0)
  const failure = failed
    ? failureView({
        family: reasonFamily[shared.status(failed).reason ?? 'unknown'],
        chargedCents: sum((m) => m.chargedCents),
        retryCents: shared.canBuy ? sum((m) => m.retryCents) : null,
        operator: false,
      })
    : undefined
  const retry = failed ? shared.status(failed).due : []
  const retryCents = failure?.action.kind === 'retry' ? failure.action.priceCents : undefined
  const buy =
    !shared.parts.length &&
    shared.canBuy &&
    (failed ? retryCents !== undefined && retryCents === shared.priceOf(retry) : shared.due.length > 0)
  // Orders of this website that have not reached the supplier yet. Stopping them
  // charges only what was delivered and releases the rest.
  const stoppable = [
    ...new Set(
      shared.modules.flatMap((m) =>
        m.state === 'running' && m.canCancel && m.orderId ? [m.orderId] : [],
      ),
    ),
  ]
  const stop = () =>
    run(
      async () => {
        const results = await Promise.all(
          stoppable.map((id) =>
            client.cancelMarket(id).catch((e: unknown) => {
              // Already with the supplier: it finishes, the status shows the delivery.
              if (!alreadySent(e)) throw e
              setSent(true)
              return undefined
            }),
          ),
        )
        setSettled(results.filter((c) => c !== undefined))
        shared.refresh()
      },
      () => undefined,
    )
  const stopped = shared.busy ? (sent ? t('esAlreadySent') : undefined) : stoppedText(settled, t, locale)
  function action() {
    if (shared.busy) return undefined
    // The first fetch goes to the supplier that leads.
    if (shared.supplied?.leading === 'seranking' && site.canStart && !shared.parts.length)
      return <SecondDomainOrder shared={shared} supplied={shared.supplied} kind="first" />
    // Only link data has a price here. The button says so, the step to all data comes first.
    const partial = !failed && ofSelection(reason)
    if (buy)
      return (
        <>
          {partial && <SelectionFix reason={reason} choose={choose} />}
          {!failed && <TargetFetch lists={shared.aimed} buy={shared.buyTarget} />}
          <Button
            variant={partial || (!failed && shared.aimed.due.length > 0) ? 'plain' : 'primary'}
            icon={failed ? 'refresh' : 'download'}
            onClick={() => {
              setSettled(undefined)
              if (failed) shared.buy(retry)
              else shared.buyAll()
            }}
          >
            {t('esPrice', {
              label: t(failed ? 'dvEsRetry' : partial ? 'dvFetchLinks' : 'dvFetchAll'),
              price: retryCents === 0 ? t('esFree') : euro(retryCents ?? shared.dueCents, locale),
            })}
          </Button>
        </>
      )
    if (shared.parts.length)
      return (
        <Button
          variant="primary"
          icon="next"
          disabled={pending}
          onClick={() => run(shared.open, () => undefined)}
        >
          {t('esPrice', { label: t('dvOpenView'), price: t('esFree') })}
        </Button>
      )
    return ofSelection(reason) ? <SelectionFix reason={reason} choose={choose} /> : provider?.action
  }
  function costNote() {
    const free = failed && freeLabel(shared.status(failed).reason ?? 'unknown', formerConnect)
    return (
      stopped ??
      (failure?.nothingCharged
        ? free && t(free)
        : failure?.action.kind === 'none' && failure.action.note
          ? t(failure.action.note)
          : buy && !failed && shared.fullCents > shared.dueCents
            ? t('esReused', { full: euro(shared.fullCents, locale) })
            : undefined)
    )
  }

  return (
    <>
      {shared.own && (
        <Row>
          <Measured shared={shared} span={12} alone />
        </Row>
      )}
      <EmptyState
        state={state}
        backdrop={<DomainBackdrop tab={tab} />}
        title={
          state === 'running'
            ? t('dvEsRunning')
            : state === 'failed'
              ? t('dvEsFailed')
              : provider && reason === 'provider'
                ? provider.title
                : state === 'locked'
                  ? t('dvEsLocked')
                  : t('dvEmptyTitle', { domain: shared.domain })
        }
        note={
          state === 'failed' && failed
            ? text(shared.status(failed))
            : ofSelection(reason)
              ? t(blockNote[reason])
              : undefined
        }
        ask={provider?.ask ?? lock.ask}
        cancel={
          state === 'running' && stoppable.length > 0 ? (
            <Button variant="link" disabled={pending} onClick={stop}>
              {t('esCancel')}
            </Button>
          ) : undefined
        }
        progress={
          state === 'running'
            ? {
                done: ready.length,
                total: all.length,
                label: t('esSteps', { n: ready.length, total: all.length }),
              }
            : undefined
        }
        action={action()}
        fine={costNote()}
        reference={
          failure?.reference
            ? {
                text: t('fvReference', { id: failure.reference }),
                value: failure.reference,
                copyLabel: t('fvCopyReference'),
              }
            : undefined
        }
        parts={state === 'locked' ? undefined : parts}
        partsLabel={t('esPartsReady', { n: parts.filter((p) => p.ready).length, total: all.length })}
      />
      {problem}
    </>
  )
}

// The shape of each tab, without values.
function DomainBackdrop({ tab }: { tab: Tab }) {
  const { t } = usePage()
  const keyword = t('dvGhostKeyword')
  if (tab === 'opportunities')
    return (
      <GhostTable
        label={t('dvTabOpportunities')}
        columns={[
          keyword,
          t('dvGhostPosition'),
          t('dvGhostVolume'),
          t('dvGhostDifficulty'),
          t('dvGhostPotential'),
        ]}
        rows={10}
      />
    )
  if (tab === 'rankings')
    return (
      <>
        <GhostChart label={t('dvGhostSpread')} kind="bars" short />
        <GhostTable
          label={t('dvBlockRankings')}
          columns={[
            keyword,
            t('dvGhostPosition'),
            t('dvGhostChange'),
            t('dvGhostVolume'),
            t('dvGhostUrl'),
          ]}
          rows={6}
        />
      </>
    )
  if (tab === 'market')
    return (
      <GhostGrid columns="2fr 1fr">
        <GhostChart label={t('dvGhostVisibility')} />
        <GhostTable
          label={t('dvBlockRivals')}
          columns={[t('dvGhostDomain'), t('dvGhostShared')]}
          rows={7}
        />
      </GhostGrid>
    )
  const kpis = (
    <GhostKpis
      labels={[t('dvGhostTraffic'), t('dvGhostKeywords'), t('dvGhostDomains'), t('dvGhostAuthority')]}
    />
  )
  if (tab === 'history')
    return (
      <>
        {kpis}
        <GhostChart label={t('dvTabHistory')} />
      </>
    )
  return (
    <>
      {kpis}
      <GhostGrid columns="2fr 1fr 1fr">
        <GhostChart label={t('dvGhostTrend')} />
        <GhostList label={t('dvGhostTop')} />
        <GhostList label={t('dvBlockRivals')} />
      </GhostGrid>
    </>
  )
}

export function DomainOverview() {
  const { site, t } = usePage()
  const settings = useSiteOptions()
  const head = useHead()
  return (
    <ResultPanel query={settings} head={<PageHeader title={head.title} tabs={head.tabs} />}>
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
