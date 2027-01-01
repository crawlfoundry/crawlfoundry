import { useCallback, useRef, useState, type ReactNode } from 'react'
import { ownerOf } from '@crawlfoundry/contracts/documents'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import type { MarketSeries, MarketSeriesCommand } from '@crawlfoundry/contracts/market-series'
import { Badge, Button, Dialog, Layers, Notice, Pager, Segments, ToolButton } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand, useDeadlines } from './evidence.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { regionParams } from './keyword-region.ts'
import { useOrderUpdates } from './keyword-orders.tsx'
import { sameTarget, validSeries, type Target } from './market-series-data.ts'
import { SeriesForm } from './market-series-form.tsx'
import { SeriesDates, SeriesReview, SeriesTarget, SeriesTerms } from './market-series-review.tsx'
import { OrderSummary } from './market-purchase.tsx'
import { pagerText } from './overview-pager.ts'
import { Paged } from './paged.tsx'
import { intervals, utc } from './series-cadence.tsx'
import { useSiteOptions } from './site-options.ts'

const states = {
  active: ['rcActive', 'teal'],
  paused: ['rcPaused', 'neutral'],
  blocked: ['koBlocked', 'amber'],
  complete: ['dsComplete', 'blue'],
  ended: ['rcEnded', 'neutral'],
} as const
const reasons = {
  permission: 'rcPermission',
  rates: 'rcRateChanged',
  budget: 'rcFunds',
  overlap: 'rcOverlap',
} as const
type Screen = { kind: 'new' } | { kind: 'resume' | 'end' | 'edit' | 'inspect'; plan: MarketSeries }
type Action = MarketSeriesCommand['action']
const shownRows = 3

// compact: an icon in the page head, named by its tooltip.
export function MarketSeriesPanel({ compact, ...target }: Target & { compact?: boolean }) {
  const { site, t, generation } = usePage()
  const [open, show] = useState(false)
  const options = useSiteOptions()
  if (
    !site.canStart ||
    !site.modules?.includes(ownerOf.domainSnapshot) ||
    !options.isSuccess ||
    !options.data.canManage ||
    options.data.workspaceId !== site.workspaceId
  )
    return null
  return (
    <>
      {compact ? (
        <ToolButton icon="history" label={t('dsTitle')} onClick={() => show(true)} />
      ) : (
        <Button icon="history" onClick={() => show(true)}>
          {t('dsTitle')}
        </Button>
      )}
      {open && (
        <Schedules
          key={JSON.stringify([generation, site.workspaceId, site.accessRevision, target])}
          target={target}
          close={() => show(false)}
        />
      )}
    </>
  )
}

function Schedules({ target, close }: { target: Target; close: () => void }) {
  const { t, locale, client, site, feed, generation } = usePage()
  const [leaf, turn] = useState(1)
  // The server hands out thirty at once, the window shows a few of them.
  const page = Math.floor(((leaf - 1) * shownRows) / 30) + 1
  const first = ((leaf - 1) * shownRows) % 30
  const [screen, show] = useState<Screen>()
  const [success, saved] = useState(false)
  const { run, busy, error, retryable, dismiss } = useCommand()
  const locked = useRef(false)
  const query = useSiteQuery(['market-series', page], async (signal) => {
    const data = await client.marketSeries(page, signal)
    if (
      data.workspaceId !== site.workspaceId ||
      data.items.some((p) => p.state === 'quoted' || !validSeries(p, site.workspaceId))
    )
      throw new RequestError('proxy')
    return data
  })
  const { refetch } = query
  const refresh = useCallback(() => {
    refetch().catch(() => undefined)
  }, [refetch])
  const items = query.data?.items ?? []
  const due = useDeadlines(items.flatMap((p) => (p.state === 'active' && p.nextAt ? [p.nextAt] : [])))
  useOrderUpdates(
    !query.isError &&
      (!!due ||
        items.some((p) =>
          p.runs.some(({ order }) => order.state === 'queued' || order.state === 'checking'),
        )),
    refresh,
  )

  function navigate(next?: Screen) {
    saved(false)
    dismiss()
    show(next)
  }
  function change(action: Action, plan: MarketSeries) {
    if (busy || locked.current || feed.getSnapshot().generation !== generation) return
    const { id, version, totalCents, totalExternalUsd } = plan
    const input: MarketSeriesCommand =
      action === 'start' || action === 'resume'
        ? { action, id, version, confirmed: true, totalCents, totalExternalUsd }
        : { action, id, version }
    locked.current = true
    saved(false)
    run(
      async () => {
        try {
          const updated = await client.changeMarketSeries(input)
          if (
            !validSeries(updated, site.workspaceId) ||
            updated.id !== id ||
            updated.version <= version ||
            updated.state !== (action === 'end' ? 'ended' : action === 'pause' ? 'paused' : 'active') ||
            updated.host !== plan.host ||
            updated.slots.some((at, i) => at !== plan.slots[i]) ||
            !sameTarget(updated.selection, plan.selection) ||
            updated.totalCents !== totalCents ||
            updated.totalExternalUsd !== totalExternalUsd ||
            updated.rows !== plan.rows ||
            updated.simulated !== plan.simulated ||
            (plan.payer !== undefined && updated.payer !== plan.payer) ||
            updated.priceVersion !== plan.priceVersion ||
            updated.cadence !== plan.cadence ||
            updated.maximumRuns !== plan.maximumRuns ||
            updated.firstAt !== plan.firstAt
          )
            throw new RequestError('proxy')
        } finally {
          locked.current = false
          // A lost response can follow a commit. Re-read the list without replaying the command.
          show(undefined)
          if (action === 'start' && leaf !== 1) turn(1)
          else refresh()
        }
      },
      () => saved(true),
    )
  }
  const problem = retryable
    ? 'rcFailed'
    : error instanceof RequestError && error.code === 'conflict'
      ? 'dsChanged'
      : errorLabel(error)
  const current =
    screen && screen.kind !== 'new'
      ? items.find((item) => item.id === screen.plan.id && item.version === screen.plan.version)
      : undefined
  const cancel = () => navigate()
  const back = (
    <Button disabled={busy} onClick={cancel}>
      {t(screen?.kind === 'inspect' ? 'back' : 'cancel')}
    </Button>
  )
  const blocked = busy || query.isFetching
  return (
    <Dialog
      title={t('dsTitle')}
      closeLabel={t('close')}
      close={() => {
        if (!busy) close()
      }}
      settled={!screen}
    >
      <div className="ko-sheet stack compact rc-form">
        {!screen ? (
          <>
            {success && <Notice tone="teal" icon="done" title={t('dsSaved')} />}
            {!!error && <Notice alert tone="teal" title={t(problem)} />}
            <SeriesTarget {...target} />
            <Button
              icon="history"
              disabled={blocked || !query.isSuccess}
              onClick={() => navigate({ kind: 'new' })}
            >
              {t('dsNew')}
            </Button>
            <div className="feature-row split">
              <strong className="grow truncate" title={site.domain}>
                {t('dsAll', { site: site.domain })}
              </strong>
              <ToolButton
                icon="refresh"
                label={t('koCheck')}
                disabled={blocked}
                onClick={() => {
                  navigate()
                  refresh()
                }}
              />
            </div>
            <ResultPanel query={query}>
              {({ items, total }) => (
                <>
                  {!total && <p className="sub">{t('dsEmpty')}</p>}
                  {total > 0 && (
                    <div className="rc-entries" data-full={total > shownRows || undefined}>
                      {items.slice(first, first + shownRows).map((plan) => (
                        <Entry
                          key={plan.id}
                          plan={plan}
                          busy={blocked}
                          open={(kind) => {
                            if (kind === 'resume') refresh()
                            navigate({ kind, plan })
                          }}
                          pause={() => change('pause', plan)}
                        />
                      ))}
                    </div>
                  )}
                  {total > shownRows && (
                    <Pager
                      compact
                      page={leaf}
                      pageSize={shownRows}
                      total={total}
                      sizes={[shownRows]}
                      change={(next) => {
                        if (!busy) turn(next.page)
                      }}
                      text={pagerText(t, locale)}
                    />
                  )}
                </>
              )}
            </ResultPanel>
          </>
        ) : screen.kind === 'new' || screen.kind === 'edit' ? (
          <SeriesForm
            target={screen.kind === 'new' ? target : screen.plan.selection}
            previous={screen.kind === 'edit' ? screen.plan : undefined}
            busy={busy}
            start={(plan) => change('start', plan)}
            cancel={cancel}
          />
        ) : !current || query.isError ? (
          <>
            <Notice tone="amber" title={t('dsChanged')} />
            {back}
          </>
        ) : screen.kind === 'resume' ? (
          <>
            <SeriesReview
              plan={current}
              busy={blocked}
              confirm={() => change('resume', current)}
              back={cancel}
            />
          </>
        ) : screen.kind === 'inspect' ? (
          <Inspect plan={current} busy={blocked} back={back} close={close} />
        ) : (
          <>
            <SeriesTarget {...current.selection} />
            <Notice tone="amber" title={t('rcEndHint')} />
            <div className="actions end">
              {back}
              <Button disabled={blocked} onClick={() => change('end', current)}>
                {t('rcEndConfirm')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}

function Entry({
  plan,
  busy,
  open,
  pause,
}: {
  plan: MarketSeries
  busy: boolean
  open: (kind: 'resume' | 'end' | 'edit' | 'inspect') => void
  pause: () => void
}) {
  const { t, locale } = usePage()
  const { state, selection, reason } = plan
  if (state === 'quoted') return null
  const [label, tone] = states[state]
  const { domain } = selection
  const editable = state === 'active' || state === 'paused' || state === 'blocked'
  return (
    <article aria-label={domain} className="rc-entry">
      <div className="rc-entry-text">
        <SeriesTarget {...selection} />
        <span className="sub">
          {t(intervals[plan.cadence])} ·{' '}
          {t('rcProgress', { sent: plan.admitted, total: plan.maximumRuns })}
        </span>
        {plan.nextAt && (
          <span className="sub">
            {t('rcNext')} · {utc(plan.nextAt, locale)}
          </span>
        )}
        {reason && <span className="sub">{t(reasons[reason])}</span>}
        {state === 'paused' && !plan.canResume && (
          <span className="sub">{t('rcResumeUnavailable')}</span>
        )}
      </div>
      <div className="rc-entry-side">
        <span>
          <Badge tone={tone}>{t(label)}</Badge>
          {plan.simulated && <Badge tone="blue">{t('koSimulated')}</Badge>}
        </span>
        <span>
          {editable && (
            <>
              {state === 'active' && (
                <ToolButton icon="pause" label={t('rcPause')} disabled={busy} onClick={pause} />
              )}
              {plan.canResume && (
                <ToolButton
                  icon="play"
                  label={t('rcResume')}
                  disabled={busy}
                  onClick={() => open('resume')}
                />
              )}
              <ToolButton icon="edit" label={t('dsEdit')} disabled={busy} onClick={() => open('edit')} />
              <ToolButton icon="close" label={t('rcEnd')} disabled={busy} onClick={() => open('end')} />
            </>
          )}
          <ToolButton
            icon="list"
            label={t('rcInspect')}
            disabled={busy}
            onClick={() => open('inspect')}
          />
        </span>
      </div>
    </article>
  )
}

// What a schedule costs, when it runs and what came of it.
function Inspect({
  plan,
  busy,
  back,
  close,
}: {
  plan: MarketSeries
  busy: boolean
  back: ReactNode
  close: () => void
}) {
  const { t, locale, go, path, site } = usePage()
  const { runs } = plan
  const { domain, market } = plan.selection
  const [part, show] = useState<'price' | 'dates' | 'runs'>(runs.length ? 'runs' : 'price')
  function finish(id: string) {
    close()
    go(path, {
      site: site.workspaceId,
      term: marketDomain(domain) === marketDomain(site.domain) ? undefined : domain,
      ...regionParams(market),
      kwLocation: market.location ?? undefined,
      zeit: '480',
      marketDoc: id,
    })
  }
  return (
    <>
      <SeriesTarget {...plan.selection} />
      <Segments
        label={t('rcInspect')}
        value={part}
        change={show}
        options={[
          { value: 'runs', label: t('dsRuns') },
          { value: 'price', label: t('evStepPrice') },
          { value: 'dates', label: t('dsStepDates') },
        ]}
      />
      <Layers
        at={part}
        of={[
          {
            key: 'runs',
            node: runs.length ? (
              <Paged items={runs}>
                {(shown) => (
                  <div className="stack compact">
                    {shown.map(({ scheduledAt, order }) => (
                      <div key={order.id}>
                        <strong>{t('rcPlanned', { date: utc(scheduledAt, locale) })}</strong>
                        <OrderSummary order={order} finish={finish} busy={busy} exact />
                      </div>
                    ))}
                  </div>
                )}
              </Paged>
            ) : (
              <p>{t('rcNoRuns')}</p>
            ),
          },
          {
            key: 'price',
            node: (
              <div className="stack compact">
                <SeriesTerms plan={plan} />
              </div>
            ),
          },
          { key: 'dates', node: <SeriesDates slots={plan.slots} /> },
        ]}
      />
      <div className="actions end">{back}</div>
    </>
  )
}
