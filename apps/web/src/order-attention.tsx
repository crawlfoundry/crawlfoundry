import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AttentionQuery,
  type AttentionCrawl,
  type AttentionGroup,
  type OrderAttention,
} from '@crawlfoundry/contracts/order-attention'
import { crawlConsent } from '@crawlfoundry/contracts/audit'
import { Button, Dialog, Icon, Notice, type SymbolName } from '@crawlfoundry/ui'
import { api, RequestError, workspaceApi } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { reportNames } from './market-report-data.ts'
import type { Label, Locale } from './messages.ts'
import {
  buyMissing,
  measureMissing,
  payable,
  rankingOffer,
  type Outcome,
  type RankingOffer,
} from './order-attention-buy.ts'
import { channelPayer, payerText } from './balance-wording.ts'
import { orderKindLabel } from './order-details.tsx'
import { Balance, MissingCosts, MissingList, type MissingEntry } from './order-missing.tsx'
import { ceiling, euro, inEuro, Price, shareTexts, supplierAmount } from './order-money.tsx'
import { lineLabels } from './purchase-preview.tsx'
import { offerBudget, offerLines, remainingQuotes } from './rankings-price.ts'
import { Paged } from './paged.tsx'
import { OwnLimit } from './team-spending-request.tsx'

const icons = { reports: 'document', rankings: 'trend', crawls: 'audit' } as const satisfies Record<
  string,
  SymbolName
>
const titles = { reports: 'oaReports', rankings: 'oaRankings', crawls: 'oaCrawls' } as const
const moving = {
  reports: 'oaReportsRunning',
  rankings: 'oaRankingsRunning',
  crawls: 'oaCrawlsRunning',
} as const
const actions = { reports: 'oaFetch', rankings: 'oaMeasure', crawls: 'oaRestart' } as const
const partOf = ({ cause }: AttentionGroup) =>
  cause === 'rankings' ? 'rankings' : cause === 'crawl' ? 'crawls' : 'reports'
const stops = { budget: 'oaStopBudget', changed: 'oaStopChanged', unclear: 'oaStopUnclear' } as const

function crawlReason({ reason }: AttentionCrawl): Label {
  if (reason === 'access_changed') return 'accessChanged'
  if (reason === 'timed_out') return 'timeOut'
  return reason === null || reason === 'check_failed' ? 'failedCheck' : reason
}
function groupReason({ cause, crawls }: AttentionGroup): Label {
  if (cause !== 'crawl') return ('oaWhy_' + cause) as Label
  const reasons = new Set(crawls.map(crawlReason))
  const [first] = reasons
  return first && reasons.size === 1 ? first : 'oaWhyCrawls'
}
// A group may include wallet and supplier charges.
const chargedAmount = ({ charged }: AttentionGroup, locale: Locale, rate?: string) => {
  if (!charged) return ''
  const { cents, usd: dollars, usdCents } = charged
  const euros = cents + (usdCents ?? 0)
  return [
    ...(euros > 0 ? [euro(euros, locale)] : []),
    ...(usdCents === undefined && /[1-9]/.test(dollars) ? [supplierAmount(dollars, locale, rate)] : []),
  ].join(' + ')
}
// Use a fallback only if it applies to the whole group.
function useGroupRate(group: AttentionGroup) {
  const siteOf = useSites()
  const rates = new Set(
    [...group.reports, ...group.rankings].map((item) => siteOf(item.workspaceId)?.eurPerUsd),
  )
  return rates.size === 1 ? [...rates][0] : undefined
}

function Charged({ group, short = false }: { group: AttentionGroup; short?: boolean }) {
  const { t, locale } = usePage()
  const rate = useGroupRate(group)
  const amount = chargedAmount(group, locale, rate)
  if (short && group.cause === 'crawl') return t('oaFree')
  if (!group.charged) return t('oaUnclear')
  if (!amount) return t(short ? 'oaNothing' : 'omNothing')
  const { usd, usdCents } = group.charged
  const invoice = { usd, charged: true, rate: usdCents === undefined ? rate : undefined }
  return (
    <Price invoice={/[1-9]/.test(usd) ? invoice : undefined}>
      {short ? t('oaCharged', { amount }) : amount}
    </Price>
  )
}
function Tile({ icon, running }: { icon: SymbolName; running: boolean }) {
  return (
    <span className="db-icon" data-tone={running ? 'info' : 'warn'}>
      <Icon name={icon} />
    </span>
  )
}

type Scope = { workspaceId?: string | undefined; organizationId?: string | undefined }
// Every purchase changes the view, and a request with the former one is refused.
// The last answer stays until the next arrives. Otherwise the panel would vanish
// in between, an open dialog with it, and an order in several parts would stop.
export function useAttention({ workspaceId, organizationId }: Scope) {
  const { data, generation } = usePage()
  const query = AttentionQuery.safeParse({ view: data.view, workspaceId, organizationId })
  const scope = [generation, data.identity.session, workspaceId, organizationId].join(' ')
  const [last, keep] = useState<{ scope: string; report: OrderAttention }>()
  const request = useQuery({
    // Shares the prefix of the list, so both refresh together.
    queryKey: ['orders', generation, data.identity.session, 'attention', query.data],
    enabled: query.success,
    queryFn: ({ signal }) =>
      query.success ? api.attention(data.identity.session, query.data, signal) : null,
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) =>
      state.data?.groups.some((group) => group.running > 0) ? 5000 : state.data?.outage ? 30000 : false,
  })
  const { data: fresh, error, refetch } = request
  if (fresh && (last?.report !== fresh || last.scope !== scope)) keep({ scope, report: fresh })
  return {
    report: fresh ?? (last?.scope === scope ? last.report : undefined),
    failed: !!error && !(error instanceof RequestError && error.code === 'conflict'),
    refetch,
  }
}
// What was ordered and is still missing, one row per cause above the order list.
// Without anything open the panel is not there at all.
export function OrderAttentionPanel(scope: Scope) {
  const { t, locale } = usePage()
  const [selected, choose] = useState<AttentionGroup['cause']>()
  const { report, failed, refetch } = useAttention(scope)
  const groups = report?.groups ?? []
  const outage = report?.outage
  const current = groups.find((group) => group.cause === selected)
  // The list itself reloads after a changed view. Any other failure is said here,
  // since a missing panel means that nothing is missing.
  if (failed)
    return (
      <div className="db-missing-note">
        <Notice
          tone="amber"
          icon="warning"
          title={t('oaProblem')}
          action={
            <Button
              onClick={() => {
                refetch().catch(() => undefined)
              }}
            >
              {t('retry')}
            </Button>
          }
        />
      </div>
    )
  const paused = outage && (
    <div className="db-missing-note">
      <Notice
        tone="amber"
        icon="offline"
        title={t('oaOutage')}
        description={t('oaOutageNote', {
          time: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(outage.nextAt),
        })}
      />
    </div>
  )
  if (!groups.length) return paused ?? null
  return (
    <>
      {paused}
      <section className="db-missing" aria-label={t('oaTitle')}>
        <h2>{t('oaTitle')}</h2>
        {groups.map((group) => (
          <Row key={group.cause} group={group} show={() => choose(group.cause)} />
        ))}
        {current && <Details group={current} close={() => choose(undefined)} />}
      </section>
    </>
  )
}

function useSites() {
  const { data } = usePage()
  return (id: string) => data.sites.find((site) => site.workspaceId === id)
}

function useRestart(crawls: AttentionCrawl[]) {
  const { data } = usePage()
  const siteOf = useSites()
  const qc = useQueryClient()
  // One key per failed crawl: a repeated click never starts a second one.
  const keys = useRef(new Map<string, string>())
  const command = useCommand()
  const ready = crawls.flatMap((crawl) => {
    const site = siteOf(crawl.workspaceId)
    return crawl.state === 'open' && crawl.request && site?.canStart
      ? [{ crawl, request: crawl.request, site }]
      : []
  })
  const start = (done?: () => void) =>
    command.run(
      async () => {
        for (const { crawl, request, site } of ready) {
          const id = [crawl.workspaceId, crawl.at].join(':')
          const key = keys.current.get(id) ?? crypto.randomUUID()
          keys.current.set(id, key)
          await workspaceApi(data.identity.session, site).crawl(key, {
            ...request,
            ...crawlConsent(site, request.pageLimit),
          })
        }
        await qc.invalidateQueries({ queryKey: ['orders'] })
      },
      () => done?.(),
    )
  return { ...command, ready: ready.length > 0, start }
}

function Row({ group, show }: { group: AttentionGroup; show: () => void }) {
  const { t, locale, openSite } = usePage()
  const siteOf = useSites()
  const restart = useRestart(group.crawls)
  const { open, running, done } = group
  const part = partOf(group)
  const total = running + done
  const price = group.reports.reduce((sum, item) => sum + (item.maximumCents ?? 0), 0)
  const site = group.crawls[0] && siteOf(group.crawls[0].workspaceId)
  function action() {
    if (!open)
      return (
        <div className="db-missing-progress">
          <span>{total > 1 ? t('oaProgress', { done, total }) : t('oaRunning')}</span>
          {total > 1 && (
            <progress value={done} max={total} aria-label={t(moving[part], { count: running })} />
          )}
        </div>
      )
    if (part !== 'crawls')
      return (
        <Button icon={part === 'reports' ? 'download' : 'refresh'} onClick={show}>
          {t(actions[part])}
        </Button>
      )
    if (restart.ready)
      return (
        <Button icon="refresh" disabled={restart.pending} onClick={() => restart.start()}>
          {t('oaRestart')}
        </Button>
      )
    return site ? <Button onClick={() => openSite(site, '/audit')}>{t('oaOpenSite')}</Button> : null
  }
  return (
    <>
      <div className="db-missing-row">
        <Tile icon={icons[part]} running={!open} />
        <div className="db-missing-text">
          <Button variant="link" onClick={show}>
            {open ? t(titles[part], { count: open }) : t(moving[part], { count: running })}
          </Button>
          <span className="sub">
            {t(groupReason(group))}
            {open > 0 && running > 0 && ' ' + t('oaAlso', { count: running })}
          </span>
        </div>
        <span className="db-missing-cost">
          {!open && part === 'reports' && price > 0 ? (
            t('oaAtMost', { amount: euro(price, locale) })
          ) : (
            <Charged group={group} short />
          )}
        </span>
        <div className="db-missing-action">{action()}</div>
      </div>
      {restart.problem}
    </>
  )
}

function useEntries(group: AttentionGroup): MissingEntry[] {
  const { t, locale } = usePage()
  const siteOf = useSites()
  const name = (id: string) => siteOf(id)?.displayName ?? siteOf(id)?.domain ?? ''
  // One row for each missing part, so the list counts what the title counts.
  return [
    ...group.reports
      .filter((item) => item.state !== 'done')
      .map(({ workspaceId, request: { selection, report } }) => ({
        site: name(workspaceId),
        what: selection.domain,
        detail:
          t(report ? reportNames[report.type] : orderKindLabel(selection.kind)) +
          (report?.rival ? ' (' + t('mrGapFor', { rival: report.rival }) + ')' : ''),
      })),
    ...group.rankings.flatMap((item) =>
      item.phrases.map((phrase) => ({
        site: name(item.workspaceId),
        what: phrase,
        detail: displayDate(item.at, locale),
      })),
    ),
    ...group.crawls.map((item) => ({
      site: name(item.workspaceId),
      what: t(crawlReason(item)),
      detail: displayDate(item.at, locale),
    })),
  ]
}

// How much of what was ordered is there. Unknown for a crawl and for an order without its size.
function balance(group: AttentionGroup) {
  const { done, running, open } = group
  if (group.reports.length) return { done, running, total: done + running + open }
  // One order may be listed twice, with its open and with its running keywords.
  const orders = new Map(group.rankings.map((item) => [item.workspaceId + ' ' + item.at, item.ordered]))
  let total = 0
  for (const ordered of orders.values()) {
    if (ordered === undefined) return undefined
    total += ordered
  }
  return total >= open + running && total > 0
    ? { done: total - open - running, running, total }
    : undefined
}

export function Details({ group, close }: { group: AttentionGroup; close: () => void }) {
  const { t, locale } = usePage()
  const part = partOf(group)
  const entries = useEntries(group)
  const held = balance(group)
  const title = group.open
    ? t(titles[part], { count: group.open })
    : t(moving[part], { count: group.running })
  return (
    <Dialog title={title} close={close} closeLabel={t('close')}>
      <div className="stack">
        {held && (
          <Balance
            title={t(part === 'reports' ? 'omReportsThere' : 'omKeywordsThere', {
              done: held.done,
              total: held.total,
            })}
            {...held}
          />
        )}
        <p>{t(groupReason(group))}</p>
        <Paged items={entries} most={6}>
          {(shown) => <MissingList entries={shown} />}
        </Paged>
        {/* Stays mounted while it orders: the fresh list says that nothing is open
            before the last answer has closed the dialog. */}
        {part === 'reports' ? (
          <BuyReports
            group={group}
            before={<Charged group={group} />}
            charged={!!chargedAmount(group, locale)}
            close={close}
          />
        ) : part === 'rankings' ? (
          <BuyRankings group={group} close={close} />
        ) : (
          <Restart group={group} close={close} />
        )}
      </div>
    </Dialog>
  )
}

function useClients() {
  const { data } = usePage()
  const siteOf = useSites()
  return (id: string) => {
    const site = siteOf(id)
    return site && workspaceApi(data.identity.session, site)
  }
}
// An order in progress stops before its next part once the dialog is gone.
function useMounted() {
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return () => mounted.current
}
function Stopped({ outcome, total }: { outcome: Outcome | undefined; total: number }) {
  const { t } = usePage()
  const siteOf = useSites()
  // After raising a budget the person buys again with a click of its own.
  const [raised, raise] = useState<Outcome>()
  if (!outcome?.stop) return null
  const { workspaceId, ...limit } = outcome.limit ?? {}
  return (
    <OwnLimit
      organizationId={workspaceId && siteOf(workspaceId)?.organizationId}
      workspaceId={workspaceId}
      raised={() => raise(outcome)}
      fits={raised === outcome}
      {...limit}
    >
      <Notice
        alert
        tone="amber"
        icon="warning"
        title={t(stops[outcome.stop], { done: outcome.ordered, total })}
      />
    </OwnLimit>
  )
}

type Part = { group: AttentionGroup; close: () => void }
export function BuyReports({
  group,
  before,
  charged,
  close,
}: {
  group: Pick<AttentionGroup, 'open' | 'reports'>
  // What the orders cost so far.
  before: ReactNode
  // Whether that was anything.
  charged: boolean
  close: () => void
}) {
  const { t, locale } = usePage()
  const client = useClients()
  const active = useMounted()
  const qc = useQueryClient()
  const { run, pending, problem } = useCommand()
  const [progress, step] = useState<{ done: number; total: number }>()
  const [result, record] = useState<{ outcome: Outcome; total: number }>()
  const { items, maximumCents } = payable(group.reports)
  const rest = group.open - items.length
  const buy = () => {
    const total = items.length
    record(undefined)
    step({ done: 0, total })
    run(
      async () => {
        try {
          return await buyMissing(items, client, active, (done) => step({ done, total }))
        } finally {
          await qc.invalidateQueries({ queryKey: ['orders'] })
        }
      },
      (outcome) => {
        step(undefined)
        if (outcome.stop) record({ outcome, total })
        else close()
      },
    )
  }
  if (!group.open && !pending) return null
  return (
    <>
      {items.length > 0 && (
        <MissingCosts before={before} next={euro(maximumCents, locale)} extra={charged} />
      )}
      {rest > 0 && (
        <p className="sub">{items.length ? t('oaPart', { count: rest }) : t('oaUnavailable')}</p>
      )}
      {result && <Stopped {...result} />}
      {problem}
      <div className="actions end">
        {pending && progress && (
          <span className="sub" aria-live="polite">
            {t('oaOrdering', progress)}
          </span>
        )}
        <Button disabled={pending} onClick={close}>
          {t('close')}
        </Button>
        {items.length > 0 && (
          <Button
            review={maximumCents}
            variant="primary"
            icon="download"
            disabled={pending}
            onClick={buy}
          >
            {t('oaConfirm', { amount: euro(maximumCents, locale) })}
          </Button>
        )}
      </div>
    </>
  )
}

function BuyRankings({ group, close }: Part) {
  const { t, locale, generation, data } = usePage()
  const client = useClients()
  const active = useMounted()
  const qc = useQueryClient()
  const { run, pending, problem } = useCommand()
  const [result, record] = useState<{ outcome: Outcome; total: number }>()
  const siteOf = useSites()
  const fallbackRate = useGroupRate(group)
  const open = group.rankings.filter((item) => item.state === 'open')
  const organization = open[0] && siteOf(open[0].workspaceId)?.organization
  const total = open.reduce((sum, item) => sum + item.phrases.length, 0)
  const offers = useQuery({
    queryKey: ['ranking-offers', generation, data.identity.session, open.map((item) => item.request)],
    queryFn: async () => {
      const found: RankingOffer[] = []
      for (const item of open) {
        const api = client(item.workspaceId)
        if (api) found.push(rankingOffer(item, await api.keywordQuote(item.request)))
      }
      return found
    },
    enabled: open.length > 0,
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
  if (!open.length) return null
  if (offers.isError)
    return (
      <Notice
        tone="amber"
        icon="warning"
        title={t('oaUnavailable')}
        action={
          <Button
            onClick={() => {
              offers.refetch().catch(() => undefined)
            }}
          >
            {t('retry')}
          </Button>
        }
      />
    )
  // The frame stands while the price is on its way, so nothing moves when it arrives.
  const quotes = offers.data?.map((offer) => offer.quote) ?? []
  const offer = remainingQuotes(quotes)
  const { channel } = quotes[0] ?? {}
  const linked = channel !== 'selfhost'
  const rate = offerBudget(offer)?.eurPerUsd ?? fallbackRate
  const amount = offer.operatorCost
    ? ceiling(offer.operatorCost.cents, offer.operatorCost.usd, locale, rate)
    : euro(offer.maximumCents, locale)
  const lines = offerLines(quotes)
  const own = lines.flatMap((line) => line.usd ?? [])
  const cents = offer.operatorCost?.cents ?? undefined
  const shares =
    own.length === lines.length && lines.length
      ? shareTexts(
          rate ? own.map((value) => inEuro(value, rate)) : own,
          cents,
          locale,
          rate || cents !== undefined ? 'EUR' : 'USD',
        )
      : undefined
  const buy = () => {
    record(undefined)
    run(
      async () => {
        try {
          return await measureMissing(offers.data ?? [], client, active)
        } finally {
          await qc.invalidateQueries({ queryKey: ['orders'] })
        }
      },
      (outcome) => {
        if (!outcome.stop) return close()
        record({ outcome, total })
        offers.refetch().catch(() => undefined)
      },
    )
  }
  return (
    <>
      {result && <Stopped {...result} />}
      {problem}
      <MissingCosts
        before={<Charged group={group} />}
        next={
          offers.data && (
            <Price
              invoice={offer.operatorCost && !linked ? { usd: offer.operatorCost.usd, rate } : undefined}
            >
              {amount}
            </Price>
          )
        }
        extra={!!chargedAmount(group, locale)}
      />
      {channel && (
        <dl className="rk-add-facts">
          {lines.map((line, index) => (
            <div key={line.id}>
              <dt>
                {t(line.id === 'recheck' ? 'ppLineCountUpTo' : 'ppLineCount', {
                  label: t(lineLabels[line.id]),
                  count: line.quantity,
                })}
              </dt>
              <dd className="rk-num">
                <Price
                  invoice={shares && { usd: line.usd, unit: line.unit, quantity: line.quantity, rate }}
                >
                  {shares?.[index] ?? (line.cents === null ? '–' : euro(line.cents, locale))}
                </Price>
              </dd>
            </div>
          ))}
          <div>
            <dt>{t('ppPayer')}</dt>
            <dd>{payerText(t, channelPayer[channel], organization ?? '', quotes[0]?.simulated)}</dd>
          </div>
        </dl>
      )}
      {quotes.some((quote) => quote.recheck) && <p className="sub">{t('ppRecheckNote')}</p>}
      <div className="actions end">
        <Button disabled={pending} onClick={close}>
          {t('close')}
        </Button>
        <Button
          review={amount}
          variant="primary"
          icon="refresh"
          disabled={pending || !offers.data || offers.isFetching}
          onClick={buy}
        >
          {t('oaConfirmMeasure', { amount: offers.data ? amount : '–' })}
        </Button>
      </div>
    </>
  )
}

function Restart({ group, close }: Part) {
  const { t } = usePage()
  const { ready, start, pending, problem } = useRestart(group.crawls)
  if (!group.open && !pending) return null
  return (
    <>
      {problem}
      <MissingCosts before={t('oaFree')} next={t('oaFree')} free />
      <div className="actions end">
        <Button disabled={pending} onClick={close}>
          {t('close')}
        </Button>
        {ready && (
          <Button variant="primary" icon="refresh" disabled={pending} onClick={() => start(close)}>
            {t('oaRestart')}
          </Button>
        )}
      </div>
    </>
  )
}
