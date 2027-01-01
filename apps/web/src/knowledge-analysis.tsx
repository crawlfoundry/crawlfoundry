import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AnalysisPreview, AnalysisRun, PageGroup } from '@crawlfoundry/contracts/website-knowledge'
import { shortReference } from '@crawlfoundry/contracts/errors'
import { Button, Check, EmptyState, GhostList, Icon, Loading, Segments } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { useAi } from './ai-display.ts'
import { usePage } from './context.ts'
import { LoadProblem, useExpired } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { ProviderSetUp } from './instance-providers.tsx'
import { reading, useKnowledgeRoute, useOffer } from './knowledge-brief-api.ts'
import { Course } from './knowledge-brief-top.tsx'
import { areaView } from './knowledge-brief-view.ts'
import type { Way } from './knowledge-source.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { PurchaseFacts } from './purchase-preview.tsx'
import { TopUpButton } from './top-up.tsx'

type Status = AnalysisPreview['status']
const reasons = {
  setup: 'kxSetup',
  no_audit: 'kxNoAudit',
  no_pages: 'kxNoPages',
  unreachable: 'kxNoPrice',
  ai_day: 'kxDay',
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
    action = <TopUpButton {...page} variant="primary" view={{ organization: team }} renew={again} />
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
// A run reads a hundred pages unless somebody asks for more. The server takes five hundred.
const usual = 100
const most = 500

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

// How many pages there are, by group. An older relay sells no more than a hundred at a time, and
// then the first hundred are all that can be offered.
function useWebsitePages() {
  const all = useOffer({ pages: most }, true)
  const old = all.data?.status === 'closed'
  const first = useOffer({}, old)
  const query = old ? first : all
  return { query, old, choices: query.data?.choices ?? [] }
}

// Which pages and what they cost, below each other. Only the last button buys, and it names the
// maximum. It keeps its place at the lower edge, however long the choice above it is.
export function WebsiteWay({ canBuy, started }: { canBuy: boolean; started: () => void }) {
  const { t } = usePage()
  if (canBuy) return <WebsiteOffer started={started} />
  return (
    <div className="kx-way">
      <div className="kx-form">
        <p className="sub">{t('kxRight')}</p>
      </div>
    </div>
  )
}
function Stopped(props: { text: string; role: 'alert' | 'status'; children: ReactNode }) {
  return (
    <div className="kx-stop" role={props.role}>
      <p>{props.text}</p>
      {props.children}
    </div>
  )
}
function OfferFacts({ offer }: { offer: NonNullable<AnalysisPreview['offer']> }) {
  const { t, locale, site, data } = usePage()
  const team = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const own = offer.payer === 'supplier'
  const { connectPayer } = offer
  return (
    <PurchaseFacts
      currency={own ? 'USD' : 'EUR'}
      lines={[
        {
          label: t('kxRequests'),
          quantity: offer.groups,
          unit: offer.unitPrice,
          amount: euro(offer.maximumCents, locale),
          usd: offer.supplierUsd ?? undefined,
          hint: t('kxTenPages'),
        },
        { label: t('kxSame'), amount: t('ppFree'), hint: t('kxUnchanged') },
      ]}
      payer={
        connectPayer
          ? t('kxConnectPayer', { name: connectPayer })
          : t(own ? 'ppOwnAccess' : 'ppBalanceOf', { name: team?.name ?? '' })
      }
      available={offer.availableCents}
      expiresAt={offer.expiresAt}
      note={connectPayer ? t('kxConnectTerms') : undefined}
    />
  )
}
function SizeChoice({
  sizes,
  size,
  total,
  want,
}: {
  sizes: number[]
  size: number
  total: number
  want: (size: number) => void
}) {
  const { t } = usePage()
  return (
    <div className="kx-size">
      <span>{t('kxHowMany')}</span>
      <Segments
        label={t('kxHowMany')}
        value={String(size)}
        options={[
          ...sizes.map((size) => ({ value: String(size), label: String(size) })),
          {
            value: String(most),
            label: total < most ? t('kxEvery', { count: total }) : String(most),
          },
        ]}
        change={(value) => want(Number(value))}
      />
    </div>
  )
}
function BuyPages({
  offer,
  none,
  ready,
  pending,
  buy,
}: {
  offer: AnalysisPreview['offer'] | undefined
  // Nobody picked a group.
  none: boolean
  ready: boolean
  pending: boolean
  buy: () => void
}) {
  const { t, locale } = usePage()
  const price = offer ? euro(offer.maximumCents, locale) : ''
  return (
    <>
      <span className="kx-sum">
        <strong>
          {offer ? t('kxGroupPages', { pages: offer.pages }) : t(none ? 'kxNoGroup' : 'loading')}
        </strong>
        {offer && <small className="sub">{t('ppAtMostPrice', { price })}</small>}
      </span>
      <Button
        review={price}
        variant="primary"
        icon={pending ? 'loading' : 'book'}
        disabled={!offer || !ready || pending}
        onClick={buy}
      >
        {offer ? t(offer.connectPayer ? 'kxConnectStart' : 'kxStart', { price }) : t('kxStartBare')}
      </Button>
    </>
  )
}
function WebsiteOffer({ started }: { started: () => void }) {
  const { t } = usePage()
  const route = useKnowledgeRoute()
  const command = useCommand('website-analysis')
  const [left, leave] = useState<readonly PageGroup[]>([])
  const [wanted, want] = useState(usual)
  const { query: pages, old, choices } = useWebsitePages()
  const chosen = choices.map(({ group }) => group).filter((group) => !left.includes(group))
  const count = (groups: readonly PageGroup[]) =>
    choices.reduce((n, row) => (groups.includes(row.group) ? n + row.pages : n), 0)
  const every = count(choices.map(({ group }) => group))
  const total = count(chosen)
  const sizes = [usual, 250].filter((size) => size < total)
  const size = sizes.find((size) => size === wanted) ?? most
  const query = useOffer(
    {
      ...(left.length > 0 && { groups: chosen }),
      // A hundred is what every relay understands.
      ...(!old && total > usual && size !== usual && { pages: size }),
    },
    !left.length || chosen.length > 0,
  )
  const { offer, ready, renewed, refreshPrice, again, obstacle } = useAnalysisPrice(query)
  // While the next price is on its way, the one before stays in place, but nobody can buy for it.
  const shown = chosen.length > 0 ? query.data?.offer : undefined
  function buy() {
    if (!offer || !ready || !chosen.length) return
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
  const conflict = command.error instanceof RequestError && command.error.code === 'conflict'
  const trouble = query.isError ? (
    <Stopped text={t('kxNoPrice')} role="alert">
      <Button icon="refresh" onClick={again}>
        {t('retry')}
      </Button>
    </Stopped>
  ) : obstacle ? (
    <Stopped text={obstacle.text} role="status">
      {obstacle.action}
    </Stopped>
  ) : (conflict || renewed) && !command.pending ? (
    <p className="kx-warn" role="status">
      <Icon name="info" />
      {t('kxNewPrice')}
    </p>
  ) : (
    command.problem
  )
  // Without a price there is nothing to press, only what helps.
  const closed = query.isError || (!!obstacle && !query.data?.offer)
  return (
    <div className="kx-way">
      {choices.length > 0 ? (
        <div className="kx-form">
          {every > usual && !old && <SizeChoice sizes={sizes} size={size} total={total} want={want} />}
          <div className="kx-pages">
            {choices.map(({ group, pages }) => (
              <Check
                key={group}
                label={t(groupNames[group])}
                note={t('kxGroupPages', { pages })}
                checked={!left.includes(group)}
                disabled={command.pending}
                change={(on) => leave(on ? left.filter((other) => other !== group) : [...left, group])}
              />
            ))}
          </div>
          <p className="sub">
            {total > (shown?.pages ?? total) && t('kxFirst') + ' '}
            {t('kxOutside')}
            {old && every >= usual && ' ' + t('kxMost', { count: usual })}
          </p>
          {shown && <OfferFacts offer={shown} />}
        </div>
      ) : (
        !closed && (
          <div className="kx-form">
            {pages.isError ? <LoadProblem query={pages} /> : <Loading label={t('loading')} />}
          </div>
        )
      )}
      <footer className="kx-pay" data-closed={closed || undefined}>
        {chosen.length > 0 || !choices.length ? trouble : null}
        {!closed && (
          <BuyPages
            offer={shown}
            none={choices.length > 0 && !chosen.length}
            ready={ready}
            pending={command.pending}
            buy={buy}
          />
        )}
      </footer>
      {obstacle?.dialog}
    </div>
  )
}

const failures = {
  no_access: 'kxNoAccess',
  unreachable: 'kxUnreachable',
  no_text: 'kxNoText',
  model_price: 'aiModelPriceChanged',
  invalid_response: 'kxBadAnswer',
  unknown_receipt: 'kxUnknown',
  interrupted: 'kxInterrupted',
} as const satisfies Record<NonNullable<AnalysisRun['reason']>, Label>
// What went wrong and what it cost, as far as the server knows it.
export function useEnding() {
  const { t, locale } = usePage()
  return (run: AnalysisRun) => {
    const { reason, chargedCents: cents } = run
    if (reason === 'model_price' && cents === 0) return t('aiModelPrice')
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

// Nothing is known yet: let us read something, or start with what the person knows.
export function EmptyBrief({
  run,
  cancel,
  canBuy,
  add,
  enter,
  ask,
}: {
  run: AnalysisRun | null
  // Set while it reads.
  cancel: ReactNode
  canBuy: boolean
  // Undefined without the right to write.
  add: ((way: Way) => void) | undefined
  enter: () => void
  ask: ReactNode
}) {
  const { t } = usePage()
  const ai = useAi()
  const ending = useEnding()
  const reference = useReference()
  const frame = { backdrop: <GhostBrief /> }
  if (run && reading(run))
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
  if (!add) return <EmptyState {...frame} state="locked" title={t('kxEmpty')} ask={ask} />
  const failed = run?.state === 'failed' && canBuy
  const own = (
    <Button variant="link" onClick={enter}>
      {t('kxOwn')}
    </Button>
  )
  if (run?.state === 'failed')
    return (
      <EmptyState
        {...frame}
        state="failed"
        title={t('kxFailed')}
        note={ending(run)}
        action={
          <Button
            variant="primary"
            icon={failed ? 'refresh' : 'plus'}
            onClick={() => add(failed ? 'website' : 'address')}
          >
            {t(failed ? (run.reason === 'model_price' ? 'aiPricePreview' : 'retry') : 'kxAdd')}
          </Button>
        }
        fine={own}
        reference={reference(run)}
      />
    )
  return (
    <EmptyState
      {...frame}
      state="start"
      title={t('kxEmpty')}
      note={t(ai ? 'kxEmptyNote' : 'kxEmptyNotePlain')}
      action={
        <Button variant="primary" icon="plus" onClick={() => add('address')}>
          {t('kxAdd')}
        </Button>
      }
      fine={own}
    />
  )
}
