import './area-now.css'
import { useState, type ReactNode } from 'react'
import { Button, CheckMenu, Icon, Popover, Segments, type SymbolName } from '@crawlfoundry/ui'
import type { AreaQuote, AreaRunNow, AreaSchedule } from '@crawlfoundry/contracts/documents'
import { errorLabel, RequestError } from './api.ts'
import { finishedRun, choiceOf, useAreaNow, useAreaPrice } from './area-now-data.ts'
import type { Choice, Device, MeasureMemory, Shown } from './area-now-data.ts'
import { AreaQuoteView } from './area-quote.tsx'
import { areaAmounts } from './area-quote-data.ts'
import { runFacts, runTitle } from './area-run.tsx'
import { usePage } from './context.ts'
import { ProblemReference, useCommand, useExpired } from './evidence.tsx'
import { euro, shortPrice } from './order-money.tsx'
import { SpendingRequest, useOwnLimit } from './team-spending-request.tsx'
import { TopUpButton } from './top-up.tsx'

type Bar = {
  shown: Shown
  // The measurements of the shown keyword in the period, newest first.
  series: readonly string[] | undefined
  memory: MeasureMemory
  remember: (memory: MeasureMemory) => void
  setup: () => void
  choose: (id: string) => void
}

const clock = (at: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(at)

// Measures the stored grid of a map without leaving it. Every state has the same place and size.
export function MeasureBar(props: Bar) {
  const { t } = usePage()
  const query = useAreaNow(props.shown)
  const { data } = query
  const reload = () => {
    query.refetch().catch(() => undefined)
  }
  if (!data)
    return (
      <Row
        busy={!query.isError}
        action={
          query.isError && (
            <Button icon="refresh" onClick={reload}>
              {t('retry')}
            </Button>
          )
        }
      >
        {query.isError && <Words icon="warning" title={t(errorLabel(query.error))} />}
      </Row>
    )
  const { grid, run } = data
  if (!grid)
    return (
      <Row
        action={
          <Button icon="grid" onClick={props.setup}>
            {t('anAddGrid')}
          </Button>
        }
      >
        <Words icon="grid" title={t('anNoGrid')} note={t('anNoGridNote')} />
      </Row>
    )
  if (run?.open) return <Running grid={grid} run={run} />
  const finished = finishedRun(data, props.shown, props.memory)
  if (finished) return <Finished {...props} grid={grid} run={finished} />
  return <Offer {...props} key={grid.id} grid={grid} query={query} />
}

function Row({
  controls,
  children,
  action,
  busy = false,
}: {
  controls?: ReactNode
  children: ReactNode
  action?: ReactNode
  busy?: boolean
}) {
  const { t } = usePage()
  return (
    <section className="an-frame" aria-label={t('anLabel')} aria-busy={busy}>
      <div className="an-row">
        {controls}
        <div
          className={['an-say', controls ? '' : 'an-from-start', action ? '' : 'an-to-end'].join(' ')}
        >
          {children}
        </div>
        {action && <div className="an-act">{action}</div>}
      </div>
    </section>
  )
}

function Words({ icon, title, note }: { icon?: SymbolName; title: ReactNode; note?: ReactNode }) {
  return (
    <div className="an-words">
      {icon && <Icon name={icon} />}
      <div>
        <strong role="status">{title}</strong>
        {note && <span>{note}</span>}
      </div>
    </div>
  )
}

const looks = { mobile: ['phone', 'kwMobile'], desktop: ['monitor', 'kwDesktop'] } as const
function Controls({
  grid,
  choice,
  change,
}: {
  grid: AreaSchedule
  choice: Choice
  // Absent while it only shows what is being measured.
  change?: (choice: Choice) => void
}) {
  const { t } = usePage()
  const { keywords, devices } = grid.config
  const total = keywords.length
  const count = choice.keywords.length
  const both = choice.devices.length > 1
  return (
    <>
      <CheckMenu
        label={t('anKeywords')}
        face={count === total ? t('anAll', { total }) : t('anSome', { count, total })}
        options={keywords.map((value) => ({ value, label: value }))}
        selected={choice.keywords}
        change={(next) => change?.({ ...choice, keywords: next })}
        texts={{ all: t('anTakeAll'), none: t('anTakeNone') }}
        disabled={!change || total === 1}
      />
      <fieldset className="an-device" disabled={!change}>
        <Segments<Device | 'both'>
          label={t('kwDevice')}
          value={both ? 'both' : (choice.devices[0] ?? 'mobile')}
          change={(value) => change?.({ ...choice, devices: value === 'both' ? devices : [value] })}
          options={[
            ...devices.map((value) => ({
              value,
              icon: looks[value][0],
              label: t(looks[value][1]),
            })),
            ...(devices.length > 1
              ? [{ value: 'both' as const, icon: 'devices' as const, label: t('anBoth') }]
              : []),
          ]}
        />
      </fieldset>
    </>
  )
}

function Running({ grid, run }: { grid: AreaSchedule; run: AreaRunNow }) {
  const { t, locale, linked } = usePage()
  const [opened] = useState(() => Date.now())
  const { own, run: most } = amountsOf(run, linked, locale)
  const title =
    run.state !== 'waiting'
      ? t(run.once ? 'anRunning' : 'anPlanned')
      : run.startsAt !== null && run.startsAt > opened + 120_000
        ? t('anLater', { time: clock(run.startsAt, locale) })
        : t('anStarting')
  const progress = t('anProgress', { done: run.done, total: run.units })
  return (
    <Row controls={<Controls grid={grid} choice={run} />}>
      <div className="an-progress">
        <strong role="status">{title}</strong>
        <span>{[progress, most && t('anAtMost', { price: most })].filter(Boolean).join(' · ')}</span>
        <progress aria-label={title} value={run.done} max={run.units} />
        <small>{t(own ? 'anLeaveOwn' : 'anLeave')}</small>
      </div>
    </Row>
  )
}
const amountsOf = (run: AreaRunNow, linked: boolean, locale: 'de' | 'en') =>
  areaAmounts(
    {
      ...{ maximumRuns: 1, maximumCents: run.quotedPerRunCents },
      ...{ externalUsd: run.quotedExternalUsd, totalExternalUsd: run.quotedExternalUsd },
    },
    linked,
    locale,
  )

function Finished({
  grid,
  run,
  series,
  memory,
  remember,
  choose,
}: Bar & { grid: AreaSchedule; run: AreaRunNow }) {
  const { t, locale } = usePage()
  const { reason, cost, reference } = runFacts(run, t, locale)
  const whole = run.state === 'ready'
  const title = whole
    ? t('anReady')
    : run.state === 'partial'
      ? t('anPartial', { done: run.done, total: run.units })
      : runTitle(run, t)
  // The same keyword and device if they were measured, otherwise the first result.
  const result = series?.find((id) => run.measurements.some((key) => key === id)) ?? run.measurements[0]
  const seen = () => remember({ ...memory, seen: run.scheduleId })
  const again = (
    <Button
      icon="refresh"
      onClick={seen}
      {...(result && { title: t('anAgain'), 'aria-label': t('anAgain') })}
    >
      {!result && t('anAgain')}
    </Button>
  )
  return (
    <Row
      controls={<Controls grid={grid} choice={run} />}
      action={
        result ? (
          <>
            {again}
            <Button
              variant="primary"
              onClick={() => {
                seen()
                choose(result)
              }}
            >
              {t('anShow')}
            </Button>
          </>
        ) : (
          again
        )
      }
    >
      <Words
        icon={whole ? 'done' : 'warning'}
        title={title}
        note={[
          reason,
          cost,
          grid.state === 'active' && result && t('anUntouched'),
          !result && reference && t('fvReference', { id: reference }),
        ]
          .filter(Boolean)
          .join(' · ')}
      />
    </Row>
  )
}

function Offer({
  shown,
  memory,
  remember,
  grid,
  query,
}: Bar & { grid: AreaSchedule; query: ReturnType<typeof useAreaNow> }) {
  const page = usePage()
  const { client, linked, locale, t } = page
  const choice = choiceOf(grid, shown, memory)
  const command = useCommand(grid.id)
  const price = useAreaPrice(grid, choice, !query.isPlaceholderData)
  const quote = price.query.data
  const expired = useExpired(quote?.validUntil ?? Infinity)
  const amounts = quote && areaAmounts(quote, linked, locale)
  const renew = () => {
    command.dismiss()
    query.refetch().catch(() => undefined)
    price.query.refetch().catch(() => undefined)
  }
  // One click on this button is the consent. The server checks the shown offer again.
  function buy() {
    if (!quote?.offerId || quote.priceVersion === null) return
    if (quote.maximumCents === null || quote.totalCents === null) return
    const terms = {
      ...{ id: grid.id, version: grid.version, ...choice, offerId: quote.offerId },
      ...{ priceVersion: quote.priceVersion, maximumCents: quote.maximumCents },
      ...{ totalCents: quote.totalCents, externalUsd: quote.externalUsd },
      ...{ totalExternalUsd: quote.totalExternalUsd, confirmed: true as const },
    }
    command.run(async () => {
      try {
        await client.measureArea(terms)
      } finally {
        // An answer that got lost shows here as well, so nobody buys twice.
        price.spent()
        await query.refetch()
      }
    })
  }
  const { say, act } = offerParts()
  return (
    <Row
      busy={price.query.isFetching}
      controls={
        <Controls
          grid={grid}
          choice={choice}
          {...(!command.busy && {
            change: (next: Choice) => {
              command.dismiss()
              remember({ ...memory, grid: grid.id, choice: next })
            },
          })}
        />
      }
      action={act}
    >
      {say}
    </Row>
  )

  function offerParts(): { say: ReactNode; act?: ReactNode } {
    const again = (
      <Button icon="refresh" onClick={renew}>
        {t('anRenew')}
      </Button>
    )
    if (!choice.keywords.length)
      return {
        say: <Words title={t('anChoose')} note={t('anChooseNote')} />,
        act: (
          <Button variant="primary" icon="refresh" disabled>
            {t('anLabel')}
          </Button>
        ),
      }
    if (command.error || price.query.isError)
      return { say: <Refused error={command.error ?? price.query.error} />, act: again }
    if (!quote || !amounts)
      return {
        say: null,
        act: (
          <Button variant="primary" icon="loading" disabled>
            {t('anPricing')}
          </Button>
        ),
      }
    if (!quote.priced || quote.reason === 'rates' || amounts.run === null)
      return {
        say: <Words icon="warning" title={t('anUnpriced')} note={t('anUnpricedNote')} />,
        act: again,
      }
    if (quote.reason)
      return { say: <Short quote={quote} price={amounts.run} />, act: <More quote={quote} /> }
    if (expired && !command.busy)
      return { say: <Words icon="clock" title={t('anExpired')} note={t('anExpiredNote')} />, act: again }
    return {
      say: <Terms grid={grid} quote={quote} own={amounts.own} />,
      act: (
        <Button
          variant="primary"
          icon={command.busy ? 'loading' : 'refresh'}
          disabled={command.busy || query.isPlaceholderData}
          onClick={buy}
        >
          {t('anBuy', { price: amounts.run })}
        </Button>
      ),
    }
  }
}

function Refused({ error }: { error: unknown }) {
  const { t } = usePage()
  const changed = error instanceof RequestError && error.code === 'conflict'
  return (
    <Words
      icon="warning"
      title={t(changed ? 'anChanged' : errorLabel(error))}
      note={
        <>
          {changed && t('anChangedNote') + ' '}
          <ProblemReference error={error} />
        </>
      }
    />
  )
}

// Quantity, price per unit, validity, payer and what is left. The rest opens on a click.
function Terms({ grid, quote, own }: { grid: AreaSchedule; quote: AreaQuote; own: boolean }) {
  const { t, locale, linked, site } = usePage()
  const unit = linked ? undefined : quote.breakdown?.lookup
  const count = quote.unitCount
  const rest = linked ? null : (quote.availability?.availableCents ?? null)
  const later = quote.start?.startsAt ?? null
  const payer = quote.simulated
    ? t('koSimulated')
    : linked
      ? t('cnBalanceAt')
      : own
        ? t('ppOwnAccess')
        : quote.channel === 'connect'
          ? t('koConnectedPayer')
          : t('ppBalanceOf', { name: site.organization })
  return (
    <Popover
      label={t('anDetails')}
      look="an-terms"
      face={
        <>
          <span>
            <span>
              {unit === undefined
                ? t('anCount', { count })
                : t('anChecks', { count, price: shortPrice(unit, locale, own ? 'USD' : 'EUR') })}
              {quote.validUntil !== null &&
                ' · ' + t('anUntil', { time: clock(quote.validUntil, locale) })}
            </span>
            <span>{payer}</span>
            {(rest !== null || later !== null) && (
              <span>
                {rest !== null && (
                  <b>{t(own ? 'anFreeToday' : 'anFree', { rest: euro(rest, locale) })}</b>
                )}
                {rest !== null && later !== null && ' · '}
                {later !== null && t('anLater', { time: clock(later, locale) })}
              </span>
            )}
          </span>
          <Icon name="info" />
        </>
      }
    >
      <div className="an-details">
        <AreaQuoteView
          quote={quote}
          icon="place"
          title={grid.config.location}
          detail={t('anCount', { count })}
        />
      </div>
    </Popover>
  )
}

function useShort(quote: AreaQuote) {
  const needed = quote.availability?.budget?.maximumCents ?? quote.maximumCents ?? undefined
  return useOwnLimit({ needed, available: quote.availability?.availableCents })
}
function Short({ quote, price }: { quote: AreaQuote; price: string }) {
  const { t, locale } = usePage()
  const limit = useShort(quote)
  if (limit)
    return <Words icon="wallet" title={t(limit.limited ? 'spShort' : 'spNone')} note={limit.change} />
  const rest = quote.availability?.availableCents ?? 0
  return (
    <Words
      icon="wallet"
      title={t('anShort')}
      note={t('anShortNote', { rest: euro(rest, locale), price })}
    />
  )
}
function More({ quote }: { quote: AreaQuote }) {
  const page = usePage()
  const { site, data, t } = page
  const limit = useShort(quote)
  const [asking, ask] = useState(false)
  const payer = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  if (limit)
    return (
      limit.name &&
      !limit.own.request && (
        <>
          <Button onClick={() => ask(true)}>{t('rqAsk', { name: limit.name })}</Button>
          {asking && (
            <SpendingRequest
              organization={limit.organization}
              needed={quote.maximumCents ?? undefined}
              close={() => ask(false)}
            />
          )}
        </>
      )
    )
  return payer && <TopUpButton {...page} view={{ organization: payer }} variant="primary" />
}
