import { useMemo, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type {
  BacklinkModule,
  BacklinkPackage,
  BacklinkTableName,
  BacklinkView,
} from '@crawlfoundry/contracts/backlinks'
import {
  Button,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostTable,
  HeadRoom,
  Loading,
} from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { packageParts, useArrived, useLinkActions } from './backlinks-actions.tsx'
import { ChancesTab } from './backlinks-chances.tsx'
import { ExportSituation } from './backlinks-export.tsx'
import { FetchDialog, useReferrerFetch } from './backlinks-fetch.tsx'
import { AreaHead, AreaStand, areaTab, EarlierDays, OtherDomain } from './backlinks-head.tsx'
import { SearchImport } from './backlinks-import.tsx'
import { LinksTab } from './backlinks-links.tsx'
import { FetchFailure, packOf, type Packs } from './backlinks-parts.tsx'
import { SecondLinksOrder, useSecondLinks, withView, type SecondLinks } from './backlinks-second.tsx'
import {
  backlinkSearch,
  ownSources,
  useBacklinkMerged,
  useBacklinkPrices,
  useBacklinkTarget,
  useBacklinkView,
  useSearchPages,
  type BacklinkTarget,
} from './backlinks-state.ts'
import { SummaryTab } from './backlinks-summary.tsx'
import { useTargetLinks } from './backlinks-target.tsx'
import { useLocked } from './empty-state-owner.tsx'
import { LoadProblem } from './evidence.tsx'
import { checkedTable } from './export-backlinks.ts'
import { TargetFetch } from './target-fetch.tsx'

// The backlinks of a domain: how it stands, all links, and what to do about them. The address
// names the domain, its part, the day, the tab and the opened row (docs/backlinks.md).

const listModules = {
  domains: 'referrers',
  links: 'links',
  anchors: 'anchors',
  pages: 'linkPages',
} as const satisfies Record<BacklinkTableName, BacklinkModule>

// Every list and card of the area reads again, without leaving the page.
function useRefresh() {
  const queries = useQueryClient()
  const { site } = usePage()
  return useMemo(
    () => () => {
      queries
        .invalidateQueries({
          predicate: ({ queryKey }) =>
            queryKey[0] === 'feature' &&
            queryKey[2] === site.workspaceId &&
            String(queryKey[5]).startsWith('backlinks-'),
        })
        .catch(() => undefined)
    },
    [queries, site.workspaceId],
  )
}

export function BacklinkArea() {
  const target = useBacklinkTarget()
  return <Area key={target.domain} target={target} />
}

// Which of its tabs the page shows, and whether it still has to start.
function areaState(
  target: BacklinkTarget,
  search: Search,
  data: BacklinkView | undefined,
  // Lists of the chosen part are saved.
  parts: boolean,
  // The other supplier has data.
  second: boolean,
) {
  const modules = data?.modules
  // Parts that other areas brought in stay a hint until this page fetched on its own.
  const bare = !!modules && (!Object.keys(modules).length || data.opened === null)
  const empty = bare && !second && !modules.referrers
  // Without data of the whole domain the saved lists of the part are the page.
  const partOnly = empty && parts
  const tab = partOnly ? 'links' : areaTab(search)
  return {
    ...{ empty, tab },
    start: empty && !partOnly && tab !== 'links' && !target.at,
    lists: !!modules && (!!modules.referrers || !!modules.links || parts),
  }
}

// The saved comparison with a competitor, or one that may not be shown.
const gapOf = (packs: Packs) =>
  packOf(packs, 'competition')?.parts.find(
    ({ module, date, state }) => module === 'linkGap' && (date || state === 'withheld'),
  )

// Missing domains have a file once a comparison arrived, everything else with its lists.
const hasFile = (
  tab: ReturnType<typeof areaTab>,
  { blWin }: Search,
  packs: Packs,
  { own }: BacklinkTarget,
) => tab !== 'chances' || (own && (!!blWin || !!gapOf(packs)?.date))

// The answer that decides about the page is still on its way.
const undecided = (empty: boolean, target: BacklinkTarget, waiting: boolean) =>
  empty && !!target.part && waiting

function Area({ target }: { target: BacklinkTarget }) {
  const { t, site, search, go } = usePage()
  const refresh = useRefresh()
  const pages = useSearchPages(target.span, target.own && !target.at)
  const view = useBacklinkView(target, pages)
  const prices = useBacklinkPrices(target.domain, true)
  const links = useTargetLinks(target, prices.data?.market)
  const { data } = view
  const second = withView(useSecondLinks(target), data)
  const merged = useBacklinkMerged(ownSources, target.own && !target.at)
  const actions = useLinkActions(target, refresh)
  const referrer = useReferrerFetch(target, refresh)
  const [dialog, setDialog] = useState<DialogName>()
  // The package a person came for, or 'all' for whatever is missing or old.
  const [fetching, setFetching] = useState<BacklinkPackage | 'all'>()
  const close = () => setDialog(undefined)
  useArrived(prices.data && packageParts(prices.data.packages), refresh)
  const packs: Packs = {
    prices: prices.data,
    fetch: prices.data?.canBuy && !target.at ? setFetching : undefined,
  }
  const { empty, tab, start, lists } = areaState(
    target,
    search,
    data,
    links.documents.length > 0,
    !!second?.has,
  )
  const waiting = (prices.data?.packages ?? []).some((pack) => pack.running)
  const other = second?.leading === 'seranking'
  const importing = target.own && site.canStart ? () => setDialog('import') : undefined
  const { sources: own } = merged.data ?? {}
  return (
    <div className="stack ln-area">
      <AreaHead
        target={target}
        shown={tab}
        exporting={lists && hasFile(tab, search, packs, target) ? () => setDialog('export') : undefined}
        importing={importing}
        looking={() => setDialog('other')}
      >
        <MainAction
          {...{ target, links, second, packs, waiting }}
          instead={start || (!target.at && asksItself(tab, search, data, packs))}
          first={empty && other}
        />
      </AreaHead>
      {view.isError ? (
        <LoadProblem query={view} />
      ) : !data || undecided(empty, target, prices.isPending || links.loading) ? (
        <Loading label={t('loading')} />
      ) : tab === 'links' ? (
        <LinksTab
          {...{ target, links, second, actions, packs }}
          fetch={referrer}
          withheld={(table) =>
            !!prices.data?.withheld.includes(listModules[checkedTable(table, target.part)])
          }
          exporting={dialog === 'export'}
          exported={close}
        />
      ) : start ? (
        <Start {...{ target, packs, waiting }} own={!!merged.data?.total}>
          {other && second && site.canStart ? <SecondLinksOrder second={second} kind="first" /> : null}
        </Start>
      ) : tab !== 'chances' ? (
        <SummaryTab {...{ target, view: data, second, packs, pages, importing }} merged={merged.data} />
      ) : target.own ? (
        <ChancesTab
          {...{ target, view: data, packs, actions, pages }}
          fetch={referrer}
          exporting={dialog === 'export'}
          exported={close}
        />
      ) : (
        <ForeignChances />
      )}
      {data && !start && (
        <AreaStand
          view={data}
          search={own?.search.date}
          visits={own?.visits.to}
          days={() => setDialog('days')}
        />
      )}
      {actions.toast}
      {referrer.dialog}
      {links.dialog}
      {dialog && <AreaDialog {...{ dialog, target, close, refresh }} view={data} shown={tab} />}
      {fetching && prices.data && (
        <FetchDialog
          target={target}
          prices={prices.data}
          first={fetching === 'all' ? undefined : fetching}
          close={() => setFetching(undefined)}
          done={() => {
            refresh()
            if (search.blAt) go('/backlinks', { ...search, blAt: undefined })
          }}
        />
      )}
    </div>
  )
}

type DialogName = 'other' | 'days' | 'export' | 'import'
function AreaDialog({
  dialog,
  target,
  view,
  shown,
  close,
  refresh,
}: {
  dialog: DialogName
  target: BacklinkTarget
  view: BacklinkView | undefined
  shown: ReturnType<typeof areaTab>
  close: () => void
  refresh: () => void
}) {
  if (dialog === 'other') return <OtherDomain close={close} />
  if (dialog === 'days') return view ? <EarlierDays view={view} close={close} /> : null
  // The lists have an export of their own.
  if (dialog === 'export')
    return shown === 'overview' ? <ExportSituation target={target} close={close} /> : null
  const done = () => {
    close()
    refresh()
  }
  return <SearchImport close={close} done={done} />
}

// Without the data of its tab the page asks for them itself.
function asksItself(
  tab: ReturnType<typeof areaTab>,
  { blWin }: Search,
  data: BacklinkView | undefined,
  packs: Packs,
) {
  if (tab === 'overview' || !data) return false
  if (tab === 'links' || blWin)
    return !data.modules.referrers && !data.modules.links && !packOf(packs, 'links')?.running
  const pack = packOf(packs, 'competition')
  return !!pack && !pack.running && !gapOf(packs)
}

// The empty state carries the action, so the same button above it would be one too many.
function MainAction({
  target,
  links,
  second,
  packs,
  waiting,
  instead,
  first,
}: {
  target: BacklinkTarget
  links: ReturnType<typeof useTargetLinks>
  second: SecondLinks | undefined
  packs: Packs
  waiting: boolean
  instead: boolean
  // Nothing is saved, and the other supplier leads.
  first: boolean
}) {
  const { t, site, search } = usePage()
  const { prices, fetch } = packs
  if (links.used) return <TargetFetch lists={links} buy={links.buy} />
  if (first && second && site.canStart) return <SecondLinksOrder second={second} kind="first" />
  const elsewhere = second?.renews === 'seranking'
  const on = !instead && !target.at && !(elsewhere && !second?.held)
  // Whatever is missing or old makes it the main button of the overview. A list has its own one.
  const due =
    on && !search.blView && prices?.packages?.some(({ selected, running }) => selected && !running)
  return (
    <HeadRoom on={on}>
      <Button
        variant={due ? 'primary' : 'plain'}
        icon={waiting ? 'loading' : 'refresh'}
        disabled={!fetch || elsewhere}
        title={!prices ? undefined : !fetch ? t('lnMayNotFetch') : waiting ? t('lnComing') : undefined}
        onClick={() => fetch?.('all')}
      >
        {t('lnFetch')}
      </Button>
    </HeadRoom>
  )
}

// Chances belong to the own website.
function ForeignChances() {
  const { t, site, search, go } = usePage()
  return (
    <EmptyState
      state="empty"
      backdrop={
        <GhostTable
          label={t('lnGapDomains')}
          columns={[t('b2Domain'), t('b2Authority'), t('lnLinked')]}
          rows={9}
        />
      }
      title={t('lnChancesOwn')}
      note={t('lnChancesOwnText')}
      action={
        <Button
          variant="primary"
          onClick={() =>
            go(
              '/backlinks',
              backlinkSearch(search, { blView: 'chances', blDomain: undefined, blAt: undefined }),
            )
          }
        >
          {t('lnChancesOf', { domain: site.domain })}
        </Button>
      }
    />
  )
}

// Nothing fetched yet: the later page behind one question and one button.
function Start({
  target,
  packs,
  waiting,
  own,
  children,
}: {
  target: BacklinkTarget
  packs: Packs
  waiting: boolean
  // Its own sources already name domains.
  own: boolean
  // The first fetch at the supplier that leads, in place of the packages.
  children: ReactNode
}) {
  const { t, search, go } = usePage()
  const { fetch, prices } = packs
  const failed = waiting
    ? undefined
    : prices?.packages?.flatMap(({ parts }) => parts).find(({ failure }) => failure)?.failure
  const locked = !!prices && !fetch && !children && !waiting
  const lock = useLocked(locked)
  const lists = (patch: Partial<Search>) =>
    go('/backlinks', backlinkSearch(search, { blView: 'links', ...patch }))
  return (
    <EmptyState
      state={waiting ? 'running' : failed ? 'failed' : locked ? 'locked' : 'start'}
      backdrop={
        <GhostGrid columns="2fr 1fr">
          <GhostChart label={t('b3Course')} />
          <GhostTable label={t('b2NextSteps')} columns={[t('b2NextSteps')]} rows={4} />
          <GhostTable
            label={t('lnMoved')}
            columns={[t('b2Domain'), t('b2Authority'), t('b2Links')]}
            rows={5}
          />
          <GhostTable label={t('b3OwnSources')} columns={[t('b3OwnSources')]} rows={5} />
        </GhostGrid>
      }
      title={
        waiting
          ? t('lnComing')
          : failed
            ? t('lnLinksFailed')
            : t('lnWhoLinks', { domain: target.domain })
      }
      note={
        waiting ? (
          t('lnComingText')
        ) : failed ? (
          <FetchFailure issue={failed} />
        ) : prices?.withheld.length ? (
          t('lnWithheldText')
        ) : (
          t('lnWhoLinksText')
        )
      }
      action={
        waiting
          ? undefined
          : (children ??
            (fetch && (
              <Button
                variant="primary"
                icon={failed ? 'refresh' : 'download'}
                onClick={() => fetch('all')}
              >
                {t(failed ? 'lnFetchAgain' : 'lnFetch')}
              </Button>
            )))
      }
      ask={lock.ask}
      fine={
        own && (
          <Button variant="link" onClick={() => lists({})}>
            {t('lnOwnFirst')}
          </Button>
        )
      }
    />
  )
}
