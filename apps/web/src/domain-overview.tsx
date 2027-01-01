import { useState } from 'react'
import {
  Button,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostList,
  GhostTable,
  HeldText,
  Notice,
  PageHeader,
  ToolButton,
  type EmptyPart,
  type EmptyStateKind,
} from '@crawlfoundry/ui'
import { LoadProblem } from './evidence.tsx'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { targetKey, type MarketTarget } from '@crawlfoundry/contracts/market-target'
import type { Settings } from '@crawlfoundry/contracts/settings'
import { usePage, type Search } from './context.ts'
import { defaultStep, periodStep } from './period.ts'
import { MarketLink } from './provider-link.tsx'
import { TargetChip, Whole } from './target-field.tsx'
import { TargetFetch } from './target-fetch.tsx'
import { searchTarget, targetSearch } from './target-search.ts'
import { candidate } from './domains-data.ts'
import { BulkChecks } from './bulk-checks.tsx'
import { DomainChooser } from './domain-chooser.tsx'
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
import { blockOf, regularBlocks, blocks, type PartSource } from '@crawlfoundry/contracts/domain-view'
import type { ModuleReason } from '@crawlfoundry/contracts/domain-profile'
import type { Cancellation } from '@crawlfoundry/contracts/cancellation'
import { freeLabel } from './failure-reasons.ts'
import { failureView } from './failure-view.ts'
import type { FailureFamily } from '@crawlfoundry/contracts/errors'
import type { Label } from './messages.ts'
import { BuyDialog } from './domain-view-buy.tsx'
import { Measured, OverviewTab } from './domain-view-overview.tsx'
import { OpportunitiesTab } from './domain-view-opportunities.tsx'
import { Row, SelectionFix, blockLabel, useStateText } from './domain-view-parts.tsx'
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
  return <Profile target={target} market={market} />
}

// The age of the data lives in the tooltip of this one button.
function RefreshAction({
  shared,
  foreign,
  stand,
  empty,
}: {
  shared: Shared
  foreign: Shared['supplied']
  stand: string | undefined
  // Nothing is saved yet. The main button stands in the middle of the page then.
  empty: boolean
}) {
  const { t, locale } = usePage()
  if (shared.aimed.used) return <TargetFetch lists={shared.aimed} buy={shared.buyTarget} />
  // One width for the price, the running fetch and the age, also before any of them is known.
  const words = (text?: string) => (
    <HeldText
      room={[
        euro(88888, locale),
        t('dvRunningShort'),
        t('dvStand', { date: headDay(Date.UTC(2028, 8, 28), locale) ?? '' }),
      ]}
    >
      {text}
    </HeldText>
  )
  // What only failed before is offered again, without pushing for it on every visit.
  const failed = new Set(
    shared.modules
      .filter((m) => m.state === 'failed' && !m.rival)
      .flatMap(({ module }) => blockOf(module) ?? []),
  )
  const again = shared.due.every(({ module, rival }) =>
    shared.modules.some(
      (m) => m.module === module && (m.rival ?? undefined) === rival && m.state === 'failed',
    ),
  )
  // The head keeps its button in place, so changing the supplier moves nothing.
  if (shared.busy || canRenew(shared, foreign))
    return (
      <Button
        variant={empty || (again && !shared.busy) ? 'plain' : 'primary'}
        icon={shared.busy ? 'loading' : 'refresh'}
        disabled={shared.busy || !!foreign}
        title={
          shared.busy
            ? t('dvRunningInfo')
            : [
                stand && t('dvStand', { date: stand }),
                failed.size > 0 &&
                  t('dvLastFailed', {
                    names: [...failed].map((block) => t(blockLabel[block])).join(', '),
                  }),
                t('dvRefreshInfo'),
              ]
                .filter(Boolean)
                .join(' · ')
        }
        aria-label={
          shared.busy ? t('dvRunningFetch') : t('dvRefresh') + ' · ' + euro(shared.dueCents, locale)
        }
        onClick={shared.buyAll}
      >
        {/* Short, so every tab and the title stay in the row. */}
        {words(shared.busy ? t('dvRunningShort') : euro(shared.dueCents, locale))}
      </Button>
    )
  // Nothing to refresh: the button stays and says how old the values are.
  return stand ? (
    <Button icon="refresh" disabled title={t('dvStandCurrent')}>
      {words(t('dvStand', { date: stand }))}
    </Button>
  ) : (
    <Button icon="refresh" disabled aria-label={t(shared.loading ? 'loading' : 'dvRefresh')}>
      {words(shared.loading ? undefined : '–')}
    </Button>
  )
}

function Profile({ target, market }: { target: string; market: Market }) {
  const { site, search, go, path, t, locale } = usePage()
  const head = useHead()
  const span = Number(periodStep(search.zeit) ?? defaultStep)
  const part = searchTarget(search)
  const [asking, ask] = useState(false)
  const shared = useShared(target, market, span, () => ask(true), part)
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
  const own = marketDomain(target) === marketDomain(site.domain)
  return (
    <div className="stack dv">
      <PageHeader
        title={
          own ? (
            head.title
          ) : (
            <>
              {head.title} <bdi title={target}>{target}</bdi>
            </>
          )
        }
        tabs={head.tabs}
        context={
          <TargetChip
            domain={target}
            target={part}
            clear={() => go(path, { ...search, ...targetSearch(undefined), page: undefined })}
          />
        }
        actions={
          <>
            <MarketSeriesPanel domain={target} market={market} compact />
            {!own && (
              <ToolButton
                icon="home"
                label={t('lnBackHome', { domain: site.domain })}
                onClick={() => apply(site.domain, undefined, market)}
              />
            )}
            <ToolButton
              icon="globe"
              label={t('dvOtherDomain')}
              hint={[target, market.market, market.language].join(' · ') + ' · ' + t('dvOtherDomain')}
              onClick={() => ask(true)}
            />
          </>
        }
        main={<RefreshAction {...{ shared, foreign, stand, empty }} />}
      />
      {tab === 'checks' ? (
        <BulkChecks />
      ) : shared.failed ? (
        <LoadProblem error={shared.failed} retry={() => location.reload()} />
      ) : shared.loading ? (
        <div className="dv-loading" aria-busy="true" />
      ) : supplied?.stored.error && (empty || (tab === 'history' && !shared.docs.history)) ? (
        <LoadProblem query={supplied.stored} />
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
        <DomainChooser
          kind="domain"
          current={{ domain: target, part, market }}
          open={(chosen) => apply(chosen.domain, chosen.part, chosen.market)}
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
  not_configured: 'user',
  unreadable: 'internal',
  oversized: 'internal',
  undelivered: 'internal',
  expired: 'transient',
  revoked: 'user',
  declined: 'transient',
  unconfirmed: 'internal',
  unknown: 'internal',
} as const satisfies Record<ModuleReason, FailureFamily>

// No own fetch for this domain and market yet. Every tab shows the same state
// before the shape of its own content: what is present, what a fetch brings
// and costs, and its progress or failure in place.
function Empty({ shared, tab, choose }: { shared: Shared; tab: Tab; choose: () => void }) {
  const { t, locale, site, client, formerConnect } = usePage()
  const [settled, setSettled] = useState<Cancellation[]>()
  const [sent, setSent] = useState(false)
  const { run, pending, problem } = useCommand('domain-view-open')
  const text = useStateText()
  const provider = useProviderBlock(shared.blocked)
  // Saved parts open without a purchase, so nothing is missing then.
  const reason = shared.busy || shared.parts.length > 0 ? undefined : fetchBlock(shared)
  const lock = useLocked(reason === 'rights')
  const all = regularBlocks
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
          state === 'failed' && failed ? (
            <>
              {text(shared.status(failed))} <MarketLink issue={shared.status(failed)} />
            </>
          ) : ofSelection(reason) ? (
            t(blockNote[reason])
          ) : undefined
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
