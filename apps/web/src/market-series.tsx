import { useCallback, useRef, useState } from 'react'
import { ownerOf } from '@crawlfoundry/contracts/documents'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import type { MarketSeries, MarketSeriesCommand } from '@crawlfoundry/contracts/market-series'
import { Badge, Button, Dialog, Notice } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { useCommand, useDeadlines } from './evidence.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { regionParams } from './keyword-region.ts'
import { useOrderUpdates } from './keyword-orders.tsx'
import { sameTarget, validSeries, type Target } from './market-series-data.ts'
import { SeriesForm } from './market-series-form.tsx'
import { SeriesReview, SeriesTarget, SeriesTerms } from './market-series-review.tsx'
import { OrderSummary } from './market-purchase.tsx'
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
type Screen = { kind: 'new' } | { kind: 'resume' | 'end' | 'edit'; plan: MarketSeries }
type Action = MarketSeriesCommand['action']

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
        <Button
          variant="ghost"
          icon="history"
          className="icon-only page-tool"
          title={t('dsTitle')}
          aria-label={t('dsTitle')}
          onClick={() => show(true)}
        />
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
  const { t, client, site, feed, generation } = usePage()
  const [page, turn] = useState(1)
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
          if (action === 'start' && page !== 1) turn(1)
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
    <Button variant="ghost" disabled={busy} onClick={cancel}>
      {t('cancel')}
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
              <strong>{t('dsAll', { site: site.domain })}</strong>
              <Button
                icon="refresh"
                variant="link"
                disabled={blocked}
                onClick={() => {
                  navigate()
                  refresh()
                }}
              >
                {t('koCheck')}
              </Button>
            </div>
            <ResultPanel query={query}>
              {({ items, total }) => (
                <>
                  {!total && <p className="sub">{t('dsEmpty')}</p>}
                  {items.map((plan) => (
                    <Entry
                      key={plan.id}
                      plan={plan}
                      busy={blocked}
                      open={(kind) => {
                        if (kind === 'resume') refresh()
                        navigate({ kind, plan })
                      }}
                      pause={() => change('pause', plan)}
                      close={close}
                    />
                  ))}
                  {!busy && <Pages limit={30} page={page} total={total} change={turn} />}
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
            <SeriesReview plan={current} busy={blocked} confirm={() => change('resume', current)} />
            {back}
          </>
        ) : (
          <>
            <SeriesTarget {...current.selection} />
            <Notice tone="amber" title={t('rcEndHint')} />
            <Button disabled={blocked} onClick={() => change('end', current)}>
              {t('rcEndConfirm')}
            </Button>
            {back}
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
  close,
}: {
  plan: MarketSeries
  busy: boolean
  open: (kind: 'resume' | 'end' | 'edit') => void
  pause: () => void
  close: () => void
}) {
  const { t, locale, go, path, site } = usePage()
  const { state, selection, reason, runs } = plan
  if (state === 'quoted') return null
  const [label, tone] = states[state]
  const { domain, market } = selection
  const editable = state === 'active' || state === 'paused' || state === 'blocked'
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
    <article aria-label={domain} className="rc-entry stack compact">
      <div className="feature-row split">
        <SeriesTarget {...selection} />
        <Badge tone={tone}>{t(label)}</Badge>
        {plan.simulated && <Badge tone="blue">{t('koSimulated')}</Badge>}
      </div>
      <span>
        {t(intervals[plan.cadence])} ·{' '}
        {t('rcProgress', { sent: plan.admitted, total: plan.maximumRuns })}
      </span>
      {plan.nextAt && (
        <span>
          {t('rcNext')} · {utc(plan.nextAt, locale)}
        </span>
      )}
      {reason && <p className="sub">{t(reasons[reason])}</p>}
      {state === 'paused' && !plan.canResume && <p className="sub">{t('rcResumeUnavailable')}</p>}
      {editable && (
        <div className="actions">
          {state === 'active' && (
            <Button disabled={busy} onClick={pause}>
              {t('rcPause')}
            </Button>
          )}
          {plan.canResume && (
            <Button disabled={busy} onClick={() => open('resume')}>
              {t('rcResume')}
            </Button>
          )}
          <Button disabled={busy} onClick={() => open('edit')}>
            {t('dsEdit')}
          </Button>
          <Button disabled={busy} onClick={() => open('end')}>
            {t('rcEnd')}
          </Button>
        </div>
      )}
      <details className="rc-history">
        <summary>{t('rcInspect')}</summary>
        <div className="stack compact">
          <SeriesTerms plan={plan} />
          {!runs.length && <p>{t('rcNoRuns')}</p>}
          {runs.map(({ scheduledAt, order }) => (
            <div key={order.id}>
              <strong>{t('rcPlanned', { date: utc(scheduledAt, locale) })}</strong>
              <OrderSummary order={order} finish={finish} busy={busy} exact />
            </div>
          ))}
        </div>
      </details>
    </article>
  )
}
