import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AnalysisPreview, AnalysisRun, PageGroup } from '@crawlfoundry/contracts/website-knowledge'
import { shortReference } from '@crawlfoundry/contracts/errors'
import { Button, Check, EmptyState, GhostList, Icon, Loading, StepDialog } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useExpired } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { ProviderSetUp } from './instance-providers.tsx'
import { useKnowledgeRoute, useOffer } from './knowledge-brief-api.ts'
import { Course } from './knowledge-brief-top.tsx'
import { areaView } from './knowledge-brief-view.ts'
import type { Label } from './messages.ts'
import { euro, usdCeiling } from './order-money.tsx'
import { PurchasePreview } from './purchase-preview.tsx'
import { TopUpButton } from './top-up.tsx'

type Status = AnalysisPreview['status']
const reasons = {
  setup: 'kxSetup',
  no_audit: 'kxNoAudit',
  no_pages: 'kxNoPages',
  unreachable: 'kxNoPrice',
  limit: 'kxLimit',
  account: 'kxAccount',
  closed: 'kxClosed',
  running: 'kxRuns',
} as const satisfies Record<Exclude<Status, 'ready' | 'balance'>, Label>

// Why nothing can be bought right now, and the one step that helps, in place where it is possible.
export function useObstacle(preview: AnalysisPreview | undefined, again: () => void) {
  const page = usePage()
  const { t, locale, site, data, openSite } = page
  const [connecting, connect] = useState(false)
  if (!preview || preview.status === 'ready') return undefined
  const { status, offer } = preview
  const team = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const operator = !!data.directory?.operator
  let action: ReactNode = null
  if (status === 'no_audit' || status === 'no_pages')
    action = (
      <Button variant="primary" icon="audit" onClick={() => openSite(site, '/audit')}>
        {t('kxAudit')}
      </Button>
    )
  else if (operator && (status === 'setup' || status === 'account'))
    action = (
      <Button variant="primary" icon="link" onClick={() => connect(true)}>
        {t('kxConnect')}
      </Button>
    )
  else if (status === 'unreachable')
    action = (
      <Button icon="refresh" onClick={again}>
        {t('retry')}
      </Button>
    )
  else if (status === 'balance' && team && !offer?.connectPayer)
    action = <TopUpButton {...page} variant="primary" view={{ organization: team }} />
  return {
    status,
    text:
      status === 'balance'
        ? t('kxBalance', { price: euro(offer?.maximumCents ?? 0, locale) })
        : t(reasons[status]) + (status === 'setup' && !operator ? ' ' + t('lpSuggestSetupNext') : ''),
    action,
    // The window for the key. It stands beside the state, so it outlives a new price.
    dialog: connecting && (
      <ProviderSetUp
        kind="openrouter"
        close={() => {
          connect(false)
          again()
        }}
      />
    ),
  }
}

const groupNames = {
  company: 'kxGroupCompany',
  offer: 'kxGroupOffer',
  guide: 'kxGroupGuide',
  other: 'kxGroupOther',
} as const satisfies Record<PageGroup, Label>
const mostPages = 100

function useAnalysisPrice(query: ReturnType<typeof useOffer>) {
  const offer = query.isPlaceholderData ? undefined : query.data?.offer
  const [renewed, renew] = useState(false)
  const refetch = useRef(query.refetch)
  refetch.current = query.refetch
  const again = () => {
    refetch.current().catch(() => undefined)
  }
  const obstacle = useObstacle(query.data, again)
  const expired = useExpired(offer?.expiresAt ?? Infinity)
  function refreshPrice() {
    renew(true)
    again()
  }
  useEffect(() => {
    if (expired) refreshPrice()
  }, [expired])
  const ready = !!offer && query.data?.status === 'ready' && !query.isFetching && !expired
  return { offer, ready, renewed, refreshPrice, again, obstacle }
}

// Which pages, then what it costs. Only the last button buys, and it names the maximum.
export function AnalysisWindow({ close, started }: { close: () => void; started: () => void }) {
  const { t, locale, site, data } = usePage()
  const route = useKnowledgeRoute()
  const command = useCommand('website-analysis')
  const [left, leave] = useState<readonly PageGroup[]>([])
  // Every group is known from the first answer, so the list never changes under the hand.
  const all = useOffer(undefined, true)
  const choices = all.data?.choices ?? []
  const chosen = choices.map(({ group }) => group).filter((group) => !left.includes(group))
  const part = left.length > 0 && chosen.length > 0
  const some = useOffer(part ? chosen : undefined, part)
  const query = part ? some : all
  const { offer, ready, renewed, refreshPrice, again, obstacle } = useAnalysisPrice(query)
  const pages = choices.reduce((n, row) => (chosen.includes(row.group) ? n + row.pages : n), 0)
  const team = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const price = offer ? euro(offer.maximumCents, locale) : ''
  const own = offer?.payer === 'supplier'
  function buy() {
    if (!offer || !ready) return
    command.run(
      () =>
        route.start(offer.previewId, offer.maximumCents).catch((error: unknown) => {
          // Another price or a price of the past. The new one is asked for, never paid unseen.
          if (error instanceof RequestError && error.code === 'conflict') refreshPrice()
          throw error
        }),
      () => {
        started()
        route.refresh().catch(() => undefined)
      },
    )
  }
  const trouble = query.isError ? (
    <p className="kx-warn" role="alert">
      <Icon name="warning" />
      {t('kxNoPrice')}
      <Button variant="link" onClick={again}>
        {t('retry')}
      </Button>
    </p>
  ) : (
    obstacle && (
      <div className="kx-stop" role="status">
        <p>{obstacle.text}</p>
        {obstacle.action}
      </div>
    )
  )
  const conflict = command.error instanceof RequestError && command.error.code === 'conflict'
  return (
    <>
      <StepDialog
        title={t('kxAnalyse')}
        closeLabel={t('close')}
        close={close}
        busy={command.pending}
        steps={[
          {
            id: 'pages',
            label: t('kxStepPages'),
            ready: chosen.length > 0 && !!query.data && (!obstacle || !!offer),
            content: (
              <>
                {all.isPending ? (
                  <Loading label={t('loading')} />
                ) : (
                  choices.length > 0 && (
                    <div className="kx-pages">
                      {choices.map(({ group, pages, maximumCents }) => (
                        <Check
                          key={group}
                          label={t(groupNames[group])}
                          note={
                            maximumCents === null
                              ? t('kxGroupPages', { pages })
                              : t('kxGroupNote', { pages, price: euro(maximumCents, locale) })
                          }
                          checked={!left.includes(group)}
                          change={(on) =>
                            leave(on ? left.filter((other) => other !== group) : [...left, group])
                          }
                        />
                      ))}
                    </div>
                  )
                )}
                {choices.length > 0 && (
                  <p className="sub">
                    {t('kxOutside')}
                    {pages > mostPages && ' ' + t('kxMost', { count: mostPages })}
                  </p>
                )}
                {trouble}
              </>
            ),
          },
          {
            id: 'price',
            label: t('kxStepPrice'),
            content: offer ? (
              <>
                <PurchasePreview
                  icon="book"
                  title={t('kxOrder', { pages: offer.pages })}
                  detail={site.domain}
                  total={price}
                  totalLabel={t('ppAtMost')}
                  currency={own ? 'USD' : 'EUR'}
                  lines={[
                    {
                      label: t('kxRequests'),
                      quantity: offer.groups,
                      unit: offer.unitPrice,
                      amount: own ? usdCeiling(offer.supplierUsd ?? '0', locale) : price,
                      note: t('kxTenPages'),
                    },
                  ]}
                  payer={
                    offer.connectPayer
                      ? t('kxConnectPayer', { name: offer.connectPayer })
                      : own
                        ? t('ppOwnAccess')
                        : t('ppBalanceOf', { name: team?.name ?? '' })
                  }
                  available={offer.availableCents}
                  expiresAt={offer.expiresAt}
                  blocked={query.data?.status !== 'ready'}
                  note={offer.connectPayer ? t('kxConnectTerms') : t('kxUnchanged')}
                />
                {trouble}
                {(conflict || renewed) && !command.pending ? (
                  <p className="kx-warn" role="status">
                    <Icon name="info" />
                    {t('kxNewPrice')}
                  </p>
                ) : (
                  command.problemIn(close)
                )}
              </>
            ) : (
              (trouble ?? <Loading label={t('loading')} />)
            ),
          },
        ]}
        finish={{
          label: t(offer?.connectPayer ? 'kxConnectStart' : 'kxStart', { price }),
          icon: 'book',
          ready,
          run: buy,
        }}
      />
      {obstacle?.dialog}
    </>
  )
}

const failures = {
  no_access: 'kxNoAccess',
  unreachable: 'kxUnreachable',
  no_text: 'kxNoText',
  invalid_response: 'kxBadAnswer',
  unknown_receipt: 'kxUnknown',
  interrupted: 'kxInterrupted',
} as const satisfies Record<NonNullable<AnalysisRun['reason']>, Label>
// What went wrong and what it cost, as far as the server knows it.
export function useEnding() {
  const { t, locale } = usePage()
  return (run: AnalysisRun) => {
    const { reason, chargedCents: cents } = run
    return [
      reason && t(failures[reason]),
      cents === 0 ? t('kxFree') : cents !== null && t('kxCharged', { price: euro(cents, locale) }),
    ]
      .filter(Boolean)
      .join(' ')
  }
}
export function useReference() {
  const { t } = usePage()
  return ({ id }: AnalysisRun) => ({
    text: t('fvReference', { id: shortReference(id) }),
    value: id,
    copyLabel: t('fvCopyReference'),
  })
}

export function Reading({ run, cancel }: { run: AnalysisRun; cancel: ReactNode }) {
  const { t } = usePage()
  const label = t('kxPages', { done: run.processed, total: run.pages })
  return (
    <>
      <span>
        <strong>{t(run.state === 'cancelling' ? 'kxStopping' : 'kxReading')}</strong>{' '}
        <span className="sub">{t('kxFoundSoFar', { count: run.proposed })}</span>
      </span>
      <Course label={label} done={run.processed} total={run.pages} />
      <span className="num">{label}</span>
      {cancel}
    </>
  )
}

// The shape of the finished page: areas with lines, never numbers.
export function GhostBrief() {
  const { t } = usePage()
  return (
    <div className="kx-grid kx-ghost">
      {Object.values(areaView)
        .slice(0, 6)
        .map(({ name, icon }) => (
          <section className="panel kx-area" key={name}>
            <header className="kx-h">
              <Icon name={icon} />
              <h2>{t(name)}</h2>
            </header>
            <GhostList label={t(name)} rows={3} />
          </section>
        ))}
    </div>
  )
}

// Nothing is known yet: read the website, or start with what the person knows.
export function EmptyBrief({
  run,
  cancel,
  canBuy,
  analyse,
  enter,
  ask,
}: {
  run: AnalysisRun | null
  // Set while it reads.
  cancel: ReactNode
  canBuy: boolean
  analyse: () => void
  // Undefined without the right to write.
  enter: (() => void) | undefined
  ask: ReactNode
}) {
  const { t, locale } = usePage()
  const ending = useEnding()
  const reference = useReference()
  const busy = !!run && ['queued', 'running', 'cancelling'].includes(run.state)
  const failed = run?.state === 'failed'
  const query = useOffer(undefined, canBuy && !!enter && !busy)
  const obstacle = useObstacle(query.data, () => void query.refetch().catch(() => undefined))
  const frame = { backdrop: <GhostBrief /> }
  if (busy)
    return (
      <EmptyState
        {...frame}
        state="running"
        title={t(run.state === 'cancelling' ? 'kxStopping' : 'kxReading')}
        note={t('kxFoundSoFar', { count: run.proposed })}
        progress={{
          done: run.processed,
          total: run.pages,
          label: t('kxPages', { done: run.processed, total: run.pages }),
        }}
        cancel={cancel}
      />
    )
  if (!enter) return <EmptyState {...frame} state="locked" title={t('kxEmpty')} ask={ask} />
  if (failed)
    return (
      <EmptyState
        {...frame}
        state="failed"
        title={t('kxFailed')}
        note={ending(run)}
        action={
          canBuy && (
            <Button variant="primary" icon="refresh" onClick={analyse}>
              {t('retry')}
            </Button>
          )
        }
        fine={
          <Button variant="link" onClick={enter}>
            {t('kxOwn')}
          </Button>
        }
        reference={reference(run)}
      />
    )
  const offer = query.data?.offer
  const blocked = obstacle && obstacle.status !== 'balance'
  const own = (
    <Button variant={obstacle?.action ? 'plain' : 'primary'} icon="plus" onClick={enter}>
      {t('kxOwnFirst')}
    </Button>
  )
  return (
    <>
      <EmptyState
        {...frame}
        state="start"
        title={t('kxEmpty')}
        note={
          !canBuy
            ? t('kxRight')
            : blocked
              ? obstacle.text
              : offer
                ? t('kxEmptyPrice', { pages: offer.pages, price: euro(offer.maximumCents, locale) })
                : t('kxEmptyHint')
        }
        action={
          !canBuy ? (
            own
          ) : blocked ? (
            <span className="kx-two">
              {obstacle.action}
              {own}
            </span>
          ) : (
            <Button variant="primary" icon="book" onClick={analyse}>
              {t('kxAnalyse')}
            </Button>
          )
        }
        fine={
          canBuy &&
          !blocked && (
            <Button variant="link" onClick={enter}>
              {t('kxOwn')}
            </Button>
          )
        }
      />
      {obstacle?.dialog}
    </>
  )
}
