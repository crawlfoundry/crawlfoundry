import { useEffect, useState, type ReactNode } from 'react'
import type {
  BacklinkCheck,
  BacklinkPart,
  BacklinkPrices,
  BacklinkSource,
} from '@crawlfoundry/contracts/backlinks'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { DomainAnswer } from './domain-field.tsx'
import {
  Button,
  Check,
  Dialog,
  Field,
  Icon,
  Loading,
  EmptyState,
  PageHeader,
  Pager,
  Select,
  Table,
} from '@crawlfoundry/ui'
import { AutomationHeadControl, AutomationToolView } from './automation-tool.tsx'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { LoadProblem } from './evidence.tsx'
import { euro } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'
import { Ghost, WithheldNote } from './backlinks-cards.tsx'
import { ReviewDialog, shortList, useFetch, type Fetch } from './backlinks-purchase.tsx'
import { SituationSections } from './backlinks-situation.tsx'
import { SecondLinksOrder, useSecondLinks, withView } from './backlinks-second.tsx'
import { ExportMerged } from './backlinks-export.tsx'
import { SearchImport } from './backlinks-import.tsx'
import {
  backlinkDomain,
  longDay,
  number,
  scoreTone,
  useBacklinkChecks,
  useBacklinkMerged,
  useBacklinkPrices,
  useBacklinkTarget,
  useBacklinkView,
  useBacklinks,
} from './backlinks-state.ts'
import { mergedQuery, MergedList, SourcesCard } from './backlinks-merged.tsx'
import { useBinned } from './trash-api.ts'

// The entry of the backlink page (E1): choose a domain and the parts of a fetch,
// reopen earlier fetches and read the own website's sources merged into one list.
// A chosen domain opens the situation (backlinks-situation.tsx).

const tiles = {
  profile: ['b2SrcProfile', 'b3TileProfile'],
  domains: ['b2SrcDomains', 'b3TileDomains'],
  links: ['b2SrcLinks', 'b3TileLinks'],
  anchors: ['b2SrcAnchors', 'b3TileAnchors'],
  rivals: ['b2SrcRivals', 'b3TileRivals'],
} as const
const sourceCount = Object.keys(tiles).length
const sumCents = (parts: { maximumCents: number }[]) => parts.reduce((n, p) => n + p.maximumCents, 0)

// ---------------------------------------------------------------- query row

function QueryCard({
  input,
  setInput,
  domain,
  rivals,
  fetch,
  prices,
  pricesReady,
  check,
  quiet,
}: {
  input: string
  setInput: (value: string) => void
  domain: string | undefined
  rivals: string[]
  fetch: Fetch
  prices: BacklinkPrices | undefined
  pricesReady: boolean
  check: () => void
  // The empty state above carries the primary action.
  quiet: boolean
}) {
  const { t, locale, site } = usePage()
  const home = marketDomain(site.domain)
  const own = domain === home
  const [tried, setTried] = useState(false)
  const busy = fetch.pending || fetch.waiting
  // The competitors part names the domains it fetches: the most visible of the pool.
  const tileHint = (
    id: BacklinkSource,
    hint: (typeof tiles)[BacklinkSource][1],
    parts: BacklinkPart[],
  ) => {
    if (id !== 'rivals') return t(hint)
    if (!own) return t('b3TileRivalsOwn')
    const names = [...new Set(parts.map((p) => p.domain))]
    return names.length
      ? t('b3TileRivals', { count: names.length, names: shortList(names, t) })
      : t('b3TileRivalsEmpty')
  }
  return (
    <section className="panel bl3-query" aria-label={t('b3QueryLabel')}>
      <form
        className="bl3-query-row"
        onSubmit={(e) => {
          e.preventDefault()
          if (domain) check()
          else setTried(true)
        }}
      >
        <div className="bl3-domain">
          <Icon name="globe" />
          <Field
            type="text"
            label={t('b2DomainInput')}
            value={input}
            maxLength={2048}
            autoComplete="off"
            placeholder={t('diPlaceholder')}
            change={(value) => {
              setInput(value)
              setTried(false)
            }}
          />
          {own && <span className="bl3-own">{t('b3OwnSite')}</span>}
        </div>
        <Select
          label={t('b3Pool')}
          className="select bl3-pool"
          value={rivals.includes(domain ?? '') ? (domain as string) : ''}
          disabled={!rivals.length}
          options={[
            { value: '', label: rivals.length ? t('b3Pool') : t('b3PoolEmpty') },
            ...rivals.map((r) => ({ value: r, label: r })),
          ]}
          change={(value) => setInput(value || home)}
        />
        <Button
          type="submit"
          variant={quiet ? 'plain' : 'primary'}
          icon={busy ? 'loading' : 'search'}
          disabled={busy || (!!domain && !pricesReady)}
        >
          {fetch.parts.length && fetch.canBuy
            ? t('b3CheckPrice', { price: euro(fetch.total, locale) })
            : t('b3Open')}
        </Button>
      </form>
      <DomainAnswer t={t} value={input} change={setInput} row tried={tried} />
      <div className="bl3-tiles" role="group" aria-label={t('b3Parts')}>
        <div className={'bl3-tile own' + (own ? ' on' : ' off')}>
          <span className="bl3-tile-head">
            <Check label={t('b3TileOwn')} hiddenLabel checked={own} disabled change={() => undefined} />
            <b className="bl3-price free">{euro(0, locale)}</b>
          </span>
          <strong>{t('b3TileOwn')}</strong>
          <span className="sub">{t(own ? 'b3TileOwnHint' : 'b3TileOwnOff')}</span>
        </div>
        {(Object.keys(tiles) as BacklinkSource[]).map((id) => {
          const source = fetch.sources.find((s) => s.id === id)
          const [name, hint] = tiles[id]
          const on = !!source && !fetch.off.includes(id)
          return (
            <div key={id} className={'bl3-tile' + (on ? ' on' : '') + (source ? '' : ' off')}>
              <span className="bl3-tile-head">
                <Check
                  label={t(name)}
                  hiddenLabel
                  checked={on}
                  disabled={!source || busy}
                  change={(value) => fetch.toggle(id, value)}
                />
                <b className="bl3-price">
                  {source ? euro(sumCents(fetch.partsOf(source)), locale) : '–'}
                </b>
              </span>
              <strong>{t(name)}</strong>
              <span className="sub">{tileHint(id, hint, source?.parts ?? [])}</span>
              {id === 'rivals' && source && source.detail.length > 0 && (
                <>
                  <Select
                    label={t('b3RivalDepth')}
                    className="select bl3-depth"
                    value={fetch.daily ? 'daily' : 'monthly'}
                    disabled={busy}
                    options={[
                      { value: 'monthly', label: t('b3RivalMonthly') },
                      { value: 'daily', label: t('b3RivalDaily') },
                    ]}
                    change={(value) => {
                      fetch.setDaily(value === 'daily')
                      fetch.toggle('rivals', true)
                    }}
                  />
                  <span className="sub bl3-depth-note">
                    {t('b3RivalDailyNote', {
                      price: euro(sumCents([...source.parts, ...source.detail]), locale),
                    })}
                  </span>
                </>
              )}
            </div>
          )
        })}
      </div>
      <WithheldNote prices={prices} />
      {!fetch.review && fetch.origin === 'page' && fetch.problem}
    </section>
  )
}

// ---------------------------------------------------------------- earlier fetches

function CheckRow({
  check,
  index,
  open,
  remove,
}: {
  check: BacklinkCheck
  index: number
  open: () => void
  remove: (() => void) | undefined
}) {
  const { t, locale } = usePage()
  const names = {
    profile: 'b2SrcProfile',
    domains: 'b2SrcDomains',
    links: 'b2SrcLinks',
    anchors: 'b2SrcAnchors',
    rivals: 'b2SrcRivals',
  } as const
  return (
    <tr>
      <td>
        <Button variant="link" className="bl3-check" onClick={open}>
          <span className="bl3-avatar" aria-hidden="true">
            {check.domain[0]?.toUpperCase()}
          </span>
          <span className="bl3-two">
            <bdi>{check.domain}</bdi>
            <span className="sub">
              #{index} · {longDay(check.date, locale)} · {t(check.own ? 'b3OwnSite' : 'b3Foreign')}
            </span>
            <span className="bl2-phone sub">
              <span>
                {t('b3Parts')} {check.sources.length}/{sourceCount}
              </span>
              <span>
                {t('b2Strength')} {check.score ?? '–'}
              </span>
              <span>
                {t('b3Cost')} {check.costCents === null ? '–' : euro(check.costCents, locale)}
              </span>
            </span>
          </span>
        </Button>
      </td>
      <td className="num wide-cell">
        <span
          className="bl3-parts"
          title={check.sources.map((s) => t(names[s])).join(' · ')}
          aria-label={check.sources.map((s) => t(names[s])).join(', ')}
        >
          {check.sources.length}/{sourceCount}
        </span>
      </td>
      <td className="num">{check.domains === null ? '–' : number(check.domains, locale)}</td>
      <td className="num wide-cell">
        {check.score === null ? (
          <span className="bl2-nil">–</span>
        ) : (
          <b className={'bl2-num ' + scoreTone(check.score)}>{check.score}</b>
        )}
      </td>
      <td className="num wide-cell">{check.costCents === null ? '–' : euro(check.costCents, locale)}</td>
      <td className="bl3-row-end">
        {remove && (
          <Button
            variant="ghost"
            icon="close"
            aria-label={t('b3RemoveCheck', { domain: check.domain, date: longDay(check.date, locale) })}
            onClick={remove}
          />
        )}
      </td>
    </tr>
  )
}

const checkPage = 8
function ChecksCard({
  checks,
  open,
  removed,
}: {
  checks: NonNullable<ReturnType<typeof useBacklinkChecks>['data']>
  open: (check: BacklinkCheck) => void
  removed: () => void
}) {
  const { t, locale } = usePage()
  const api = useBacklinks()
  const command = useCommand('backlinks-remove')
  const binned = useBinned()
  const [page, setPage] = useState(1)
  const [doomed, setDoomed] = useState<BacklinkCheck>()
  const list = checks.checks
  const cost = list.reduce((n, c) => n + (c.costCents ?? 0), 0)
  const shown = list.slice((page - 1) * checkPage, page * checkPage)
  return (
    <section className="panel bl2-card bl3-checks">
      <header className="panel-title">
        <h2>{t('b3Checks')}</h2>
        <span className="sub bl2-note">
          {t('b3ChecksNote', { count: list.length })}
          {checks.canManage && ' · ' + euro(cost, locale)}
        </span>
      </header>
      <div className="bl3-table">
        <Table caption={t('b3Checks')}>
          <thead>
            <tr>
              <th>{t('b2Domain')}</th>
              <th className="num wide-cell">{t('b3Parts')}</th>
              <th className="num">{t('b2DomainsShort')}</th>
              <th className="num wide-cell">{t('b2Strength')}</th>
              <th className="num wide-cell">{t('b3Cost')}</th>
              <th>
                <span className="sr">{t('b3Remove')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((check, i) => (
              <CheckRow
                key={check.domain + check.date}
                check={check}
                index={list.length - ((page - 1) * checkPage + i)}
                open={() => open(check)}
                remove={checks.canManage ? () => setDoomed(check) : undefined}
              />
            ))}
          </tbody>
        </Table>
      </div>
      {list.length > checkPage && (
        <footer className="bl2-foot">
          <Pager
            page={page}
            pageSize={checkPage}
            total={list.length}
            sizes={[checkPage]}
            change={(next) => setPage(next.page)}
            text={pagerText(t, locale)}
          />
        </footer>
      )}
      {doomed && (
        <Dialog title={t('b3RemoveTitle')} close={() => setDoomed(undefined)} closeLabel={t('close')}>
          <div className="bl3-confirm">
            <p>{t('b3RemoveText', { domain: doomed.domain, date: longDay(doomed.date, locale) })}</p>
            <div className="bl2-detail-actions">
              <Button onClick={() => setDoomed(undefined)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                icon="trash"
                disabled={command.pending}
                onClick={() =>
                  command.run(
                    () => api.removeCheck({ domain: doomed.domain, date: doomed.date }),
                    ({ trash }) => {
                      binned({
                        kind: 'backlinks.snapshot',
                        entries: trash,
                        name: doomed.domain + ', ' + longDay(doomed.date, locale),
                        count: 1,
                      })
                      setDoomed(undefined)
                      removed()
                    },
                  )
                }
              >
                {t('b3RemoveConfirm')}
              </Button>
            </div>
            {command.problem}
          </div>
        </Dialog>
      )}
    </section>
  )
}

// have: newest day of each part other areas already brought in for the website.
function FirstCheck({
  fetch,
  importFile,
  have,
  offer,
}: {
  // The first fetch at the supplier that leads, in place of the one below.
  offer?: ReactNode
  // The fetch of the own website with the parts ticked below.
  fetch: Fetch
  importFile: () => void
  have?: Partial<Record<string, string>> | undefined
}) {
  const { t, locale, site } = usePage()
  const busy = fetch.pending || fetch.waiting
  const days = Object.values(have ?? {})
    .flatMap((d) => (d ? [d] : []))
    .toSorted()
  const newest = days.at(-1)
  const cards = [
    ['b3Course', 'line', 'b2SrcProfile'],
    ['b2Strength', 'gauge', 'b2SrcProfile'],
    ['b2Map', 'dots', 'b2SrcDomains'],
    ['b2Authority', 'bars', 'b2SrcDomains'],
    ['b2Origin', 'list', 'b2SrcDomains'],
    ['b2Features', 'stack', 'b2SrcLinks'],
    ['b2Anchors', 'stack', 'b2SrcAnchors'],
    ['b2TargetPages', 'list', 'b2SrcAnchors'],
    ['b2Rivals', 'line', 'b2SrcRivals'],
  ] as const
  // With no part to buy, the free import of a Search Console file is the way in.
  return (
    <EmptyState
      state={newest ? 'parts' : 'start'}
      backdrop={
        <ul className="bl2-preview">
          {cards.map(([title, kind, source]) => (
            <li key={title}>
              <strong>{t(title)}</strong>
              <Ghost kind={kind} />
              <span className="sub">{t(source)}</span>
            </li>
          ))}
        </ul>
      }
      title={t('b3NoCheck')}
      note={fetch.reason ?? t('b3NoCheckNote')}
      action={
        offer ||
        (fetch.canBuy && fetch.parts.length > 0 ? (
          <Button
            variant="primary"
            icon={busy ? 'loading' : 'search'}
            disabled={busy}
            onClick={() => fetch.start()}
          >
            {t('b3CheckOwn', { domain: site.domain, price: euro(fetch.total, locale) })}
          </Button>
        ) : (
          <Button variant="primary" icon="document" onClick={importFile}>
            {t('b3ImportHead')}
          </Button>
        ))
      }
      fine={newest && t('b2HaveParts', { count: days.length, date: longDay(newest, locale) })}
    />
  )
}

// ---------------------------------------------------------------- page

export function BacklinkEntry() {
  const { t, site, search, go } = usePage()
  const checks = useBacklinkChecks()
  const home = marketDomain(site.domain)
  const [input, setInput] = useState(home)
  const parsed = backlinkDomain(input)
  const [domain, setDomain] = useState(home)
  // The price follows the typed domain once it is valid and the typing rests.
  useEffect(() => {
    if (!parsed || parsed === domain) return
    const timer = window.setTimeout(() => setDomain(parsed), 400)
    return () => window.clearTimeout(timer)
  }, [parsed, domain])
  const own = domain === home
  const prices = useBacklinkPrices(domain, true)
  const ownPrices = useBacklinkPrices(home, true)
  // The own website's situation stays on this page below the merged list.
  const base = useBacklinkTarget()
  const ownTarget = { ...base, domain: home, own: true, at: undefined }
  const ownView = useBacklinkView(ownTarget)
  const second = withView(useSecondLinks(ownTarget), ownView.data)
  const sections = () =>
    document.getElementById('bl-situation')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const situation = (target: string, at?: string) =>
    target === home && !at ? sections() : go('/backlinks', { blDomain: target, ...(at && { blAt: at }) })
  const other = useFetch(
    { domain, draft: input },
    prices.data,
    () => undefined,
    () => situation(domain),
  )
  // While an own fetch runs the trend, the earlier fetches and the merged list follow it.
  const refreshOwn = () => {
    ownView.refetch().catch(() => undefined)
    refetch()
  }
  const ownFetch = useFetch(
    { domain: home, draft: input },
    ownPrices.data,
    refreshOwn,
    undefined,
    ownView.data,
  )
  const merged = useBacklinkMerged(mergedQuery(search))
  const [importing, setImporting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const refetch = () => {
    merged.refetch().catch(() => undefined)
    checks.refetch().catch(() => undefined)
  }
  const fetch = own ? ownFetch : other
  const check = () => {
    if (!parsed || fetch.pending || fetch.waiting) return
    if (parsed !== domain) return setDomain(parsed)
    if (fetch.parts.length && fetch.canBuy) fetch.start()
    else situation(parsed)
  }
  const header = (
    <PageHeader
      title={t('blTitle')}
      context={site.canStart && <AutomationHeadControl tool="links" compactOnly />}
      actions={
        <>
          {!!merged.data?.total && (
            <Button icon="download" onClick={() => setExporting(true)}>
              {t('klExport')}
            </Button>
          )}
          <Button icon="document" onClick={() => setImporting(true)}>
            {t('b3ImportHead')}
            <span className="bl3-free"> · {t('b3Free')}</span>
          </Button>
        </>
      }
    />
  )
  // The schedule of the regular check, its runs and its alert (backlink_schedules.sql).
  if (search.ansicht === 'automation')
    return (
      <div className="stack bl2 bl3">
        {header}
        <div>
          <Button
            variant="link"
            icon="left"
            onClick={() => go('/backlinks', { ...search, ansicht: undefined })}
          >
            {t('back')} · {t('blTitle')}
          </Button>
        </div>
        <AutomationToolView tool="links" />
      </div>
    )
  if (checks.isError)
    return (
      <div className="stack bl2 bl3">
        {header}
        <LoadProblem query={checks} />
      </div>
    )
  const list = checks.data
  const rivals = list?.rivals ?? []
  const hasList = !!merged.data && merged.data.overlap.merged > 0
  const pricesReady = !!(own ? ownPrices.data : prices.data) && domain === (parsed ?? domain)
  // The own website opens its full view only after a fetch from this page.
  const ownOpened = !!ownView.data && ownView.data.opened !== null
  // The page waits until it knows its order, so nothing moves down afterwards.
  if (!list || ownView.isPending || ownPrices.isPending || merged.isPending)
    return (
      <div className="stack bl2 bl3">
        {header}
        <Loading label={t('loading')} />
      </div>
    )
  // Nothing fetched or imported yet, neither for the own website nor for another
  // domain. Parts other areas brought in stay a hint.
  const first = !ownOpened && !second?.has && !hasList && !list.checks.some((c) => !c.own)
  const importFile = () => setImporting(true)
  return (
    <div className="stack bl2 bl3">
      {header}
      {first && (
        <FirstCheck
          fetch={ownFetch}
          importFile={importFile}
          have={ownView.data?.modules}
          offer={
            second?.leading === 'seranking' &&
            site.canStart && <SecondLinksOrder second={second} kind="first" />
          }
        />
      )}
      <QueryCard
        input={input}
        setInput={setInput}
        domain={parsed}
        rivals={rivals}
        fetch={fetch}
        prices={own ? ownPrices.data : prices.data}
        pricesReady={pricesReady}
        check={check}
        quiet={first}
      />
      {first || !list.checks.length ? (
        <SourcesCard merged={merged.data} ownFetch={ownFetch} importFile={importFile} first={first} />
      ) : (
        <div className="bl2-row n2 bl3-pair">
          <ChecksCard
            checks={list}
            open={(c) => situation(c.domain, c.latest ? undefined : c.date)}
            removed={refetch}
          />
          <SourcesCard merged={merged.data} ownFetch={ownFetch} importFile={importFile} />
        </div>
      )}
      {ownView.data && ((ownOpened && Object.keys(ownView.data.modules).length > 0) || second?.has) && (
        <div id="bl-situation" className="stack bl3-situation">
          <SituationSections
            target={ownTarget}
            data={ownView.data}
            fetch={ownFetch}
            prices={ownPrices.data}
            second={second}
          />
        </div>
      )}
      {/* The full list follows the situation: when its rows arrive during a check,
          nothing above moves. */}
      {hasList && <MergedList merged={merged} refetch={refetch} />}
      <ReviewDialog fetch={other} />
      <ReviewDialog fetch={ownFetch} />
      {exporting && merged.data && (
        <ExportMerged
          data={merged.data}
          query={mergedQuery(search)}
          filtered={merged.data.total < merged.data.overlap.merged}
          close={() => setExporting(false)}
        />
      )}
      {importing && (
        <SearchImport
          close={() => setImporting(false)}
          done={() => {
            setImporting(false)
            refetch()
          }}
        />
      )}
    </div>
  )
}
