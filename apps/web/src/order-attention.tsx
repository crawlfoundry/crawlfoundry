import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AttentionQuery,
  type AttentionCrawl,
  type AttentionGroup,
  type OrderAttention,
} from '@crawlfoundry/contracts/order-attention'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import { Button, Dialog, Icon, Loading, Notice, type SymbolName } from '@crawlfoundry/ui'
import { api, RequestError, workspaceApi } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { reportNames } from './market-report-data.ts'
import type { Label, Locale, Translate } from './messages.ts'
import {
  buyMissing,
  measureMissing,
  payable,
  rankingOffer,
  type Outcome,
  type RankingOffer,
} from './order-attention-buy.ts'
import { orderKindLabel } from './order-details.tsx'
import { euro, usd, usdCeiling } from './order-money.tsx'
import { lineLabels } from './purchase-preview.tsx'
import { offerLines } from './rankings-price.ts'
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
const chargedAmount = ({ charged }: AttentionGroup, locale: Locale) =>
  [
    ...(charged && charged.cents > 0 ? [euro(charged.cents, locale)] : []),
    ...(charged && /[1-9]/.test(charged.usd) ? [usd(charged.usd, locale)] : []),
  ].join(' + ')
function chargedText(group: AttentionGroup, t: Translate, locale: Locale) {
  if (group.cause === 'crawl') return t('oaFree')
  if (!group.charged) return t('oaUnclear')
  const amount = chargedAmount(group, locale)
  return amount ? t('oaCharged', { amount }) : t('oaNothing')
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
            ...(site.crawlPriceVersion != null && { priceVersion: site.crawlPriceVersion }),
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
          {!open && part === 'reports' && price > 0
            ? t('oaAtMost', { amount: euro(price, locale) })
            : chargedText(group, t, locale)}
        </span>
        <div className="db-missing-action">{action()}</div>
      </div>
      {restart.problem}
    </>
  )
}

function Sites({ group }: { group: AttentionGroup }) {
  const { t, locale } = usePage()
  const siteOf = useSites()
  const name = (site: WorkspaceOverview | undefined) => site?.displayName ?? site?.domain ?? ''
  const entries = [
    ...group.reports
      .filter((item) => item.state !== 'done')
      .map(({ workspaceId, request: { selection, report } }) => ({
        workspaceId,
        about: selection.domain,
        text:
          t(report ? reportNames[report.type] : orderKindLabel(selection.kind)) +
          (report?.rival ? ' (' + t('mrGapFor', { rival: report.rival }) + ')' : ''),
      })),
    ...group.rankings.map((item) => ({
      workspaceId: item.workspaceId,
      about: displayDate(item.at, locale),
      text: item.phrases.join(', '),
    })),
    ...group.crawls.map((item) => ({
      workspaceId: item.workspaceId,
      about: displayDate(item.at, locale),
      text: t(crawlReason(item)),
    })),
  ]
  return (
    <div className="db-missing-list">
      {[...Map.groupBy(entries, (entry) => entry.workspaceId)].map(([id, list]) => (
        <section key={id}>
          <h3>{name(siteOf(id))}</h3>
          <dl>
            {[...Map.groupBy(list, (entry) => entry.about)].map(([about, items]) => (
              <div key={about}>
                <dt>{about}</dt>
                <dd>{items.map((item) => item.text).join(', ')}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  )
}

function Details({ group, close }: { group: AttentionGroup; close: () => void }) {
  const { t, locale } = usePage()
  const part = partOf(group)
  const amount = chargedAmount(group, locale)
  const title = group.open
    ? t(titles[part], { count: group.open })
    : t(moving[part], { count: group.running })
  return (
    <Dialog title={title} close={close} closeLabel={t('close')}>
      <div className="stack">
        <p>{t(groupReason(group))}</p>
        <Sites group={group} />
        {amount && group.open > 0 && <p>{t('oaAgain', { amount })}</p>}
        {/* Stays mounted while it orders: the fresh list says that nothing is open
            before the last answer has closed the dialog. */}
        {part === 'reports' ? (
          <BuyReports group={group} close={close} />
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
  if (!outcome?.stop) return null
  const { workspaceId, ...limit } = outcome.limit ?? {}
  return (
    <OwnLimit organizationId={workspaceId && siteOf(workspaceId)?.organizationId} {...limit}>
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
  close,
}: {
  group: Pick<AttentionGroup, 'open' | 'reports'>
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
          <Button variant="primary" icon="download" disabled={pending} onClick={buy}>
            {t('oaConfirm', { amount: euro(maximumCents, locale) })}
          </Button>
        )}
      </div>
    </>
  )
}

function BuyRankings({ group, close }: Part) {
  const { t, locale, generation, data, linked } = usePage()
  const client = useClients()
  const active = useMounted()
  const qc = useQueryClient()
  const { run, pending, problem } = useCommand()
  const [result, record] = useState<{ outcome: Outcome; total: number }>()
  const open = group.rankings.filter((item) => item.state === 'open')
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
  if (offers.isPending) return <Loading label={t('loading')} />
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
  const quotes = offers.data.map((offer) => offer.quote)
  // Paid from the balance at Crawl Foundry, the maximum counts in euros.
  const held = linked ? quotes.map((quote) => quote.availability?.budget?.maximumCents) : []
  const inEuro = held.length > 0 && held.every((value) => value !== undefined)
  const cents = quotes.reduce(
    (sum, quote, i) => sum + quote.maximumCents + (inEuro ? (held[i] ?? 0) : 0),
    0,
  )
  const external = inEuro ? '0' : sumUsd(quotes.flatMap((quote) => quote.externalUsd ?? []))
  const amount = [
    ...(cents > 0 || !/[1-9]/.test(external) ? [euro(cents, locale)] : []),
    ...(/[1-9]/.test(external) ? [usdCeiling(external, locale)] : []),
  ].join(' + ')
  const buy = () => {
    record(undefined)
    run(
      async () => {
        try {
          return await measureMissing(offers.data, client, active)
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
      <dl className="rk-add-facts">
        {offerLines(quotes).map((line) => (
          <div key={line.id}>
            <dt>
              {t(line.id === 'recheck' ? 'ppLineCountUpTo' : 'ppLineCount', {
                label: t(lineLabels[line.id]),
                count: line.quantity,
              })}
            </dt>
            <dd className="rk-num">
              {line.usd !== null && !inEuro
                ? usdCeiling(line.usd, locale)
                : line.cents !== null && euro(line.cents, locale)}
            </dd>
          </div>
        ))}
      </dl>
      {quotes.some((quote) => quote.recheck) && <p className="sub">{t('ppRecheckNote')}</p>}
      <div className="actions end">
        <Button disabled={pending} onClick={close}>
          {t('close')}
        </Button>
        <Button variant="primary" icon="refresh" disabled={pending || offers.isFetching} onClick={buy}>
          {t('oaConfirmMeasure', { amount })}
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
