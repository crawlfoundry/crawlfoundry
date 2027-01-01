import './local-rankings-window.css'
import { useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Dialog, Field, Icon, Loading, Popover, Segments, StepDialog } from '@crawlfoundry/ui'
import {
  type AreaPreviewInput,
  type AreaSchedule,
  type LocalOverviewPlace,
  type LocalSurface,
  type MapsPlace,
} from '@crawlfoundry/contracts/documents'
import { addWords } from './area-data.ts'
import { placeTitle, shortDay } from './area-places.tsx'
import { MoreMoney, Refusal, ShortLine } from './area-measure.tsx'
import { AreaQuoteView } from './area-quote.tsx'
import { viaConnect } from './area-quote-data.ts'
import { isGrid, storeGrid } from './area-store.ts'
import { draftOf, newDraft, planOf, townOf, type PlanDraft, type Repeat } from './area-draft.ts'
import { consentOf, usePlanOffer, type PlanOffer } from './area-offer.ts'
import {
  GridLine,
  GridSettings,
  PlaceCredit,
  PlaceSearch,
  PlanMap,
  useGridText,
  type Change,
} from './area-window-place.tsx'
import { WordsStep } from './area-window-words.tsx'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { BusinessPane, RemoveSaved, useAdopt, useBusinesses } from './maps-business.tsx'
import type { Translate } from './messages.ts'
import { useSiteOptions } from './site-options.ts'

export type WindowStep = 'place' | 'words' | 'start'
export type LocalWindowProps = {
  surface: LocalSurface
  // The place to change. Without one a new place is made.
  place?: LocalOverviewPlace | undefined
  // A measured place without a schedule brings what was measured.
  from?: PlanDraft | undefined
  step?: WindowStep | undefined
  // Places that exist already, so nobody makes one twice by accident.
  places?: readonly LocalOverviewPlace[]
  listings?: readonly MapsPlace[]
  close: () => void
  saved: (schedule: AreaSchedule, bought: boolean) => void
  edit?: ((place: LocalOverviewPlace) => void) | undefined
}

// Needs the search market of the website before it can open, and for a known business whether
// it is still there.
export function LocalWindow(props: LocalWindowProps) {
  const { t } = usePage()
  const options = useSiteOptions()
  const title = useTitle(props)
  const known = props.place?.schedule ? draftOf(props.place.schedule) : props.from
  const business = known?.business?.saved?.id
  const businesses = useBusinesses(!!business)
  if (!options.data || (business && businesses.isPending))
    return (
      <Dialog title={title} closeLabel={t('close')} close={props.close}>
        {options.isError ? <Refusal error={options.error} /> : <Loading label={t('loading')} />}
      </Dialog>
    )
  const { market, language } = options.data
  return (
    <PlanWindow
      {...props}
      title={title}
      first={known ?? newDraft(props.surface, { market, language })}
      lost={!!business && businesses.data?.items.some(({ id }) => id === business) === false}
    />
  )
}
function useTitle({ surface, place, from }: LocalWindowProps) {
  const { t } = usePage()
  const change = !!place?.schedule || !!from
  if (surface === 'maps') return t(change ? 'lrEditBusiness' : 'lrMeasureMaps')
  return t(change ? 'lrEditPlace' : 'lrNewPlace')
}

function PlanWindow({
  surface,
  place,
  from,
  step,
  places = [],
  listings = [],
  close,
  saved,
  edit,
  title,
  first,
  lost,
}: LocalWindowProps & {
  title: string
  first: PlanDraft
  // The business of the grid was removed since. Then another one has to be chosen first.
  lost: boolean
}) {
  const { t, locale, client } = usePage()
  const cache = useQueryClient()
  const command = useCommand()
  const adopt = useAdopt()
  const maps = surface === 'maps'
  const old = place?.schedule ?? undefined
  const [draft, set] = useState(first)
  const [settings, show] = useState(false)
  const [word, type] = useState('')
  const [now] = useState(() => Date.now())
  const change: Change = (next) => {
    command.dismiss()
    set((before) => ({ ...before, ...next }))
  }
  const gone = lost && draft.business?.key === first.business?.key

  const { already, ...plan } = planOf(draft, surface, old, place?.observedAt ?? null, now)
  const { firstAt } = plan
  const terms = gone ? null : plan.terms
  const [opens] = useState(lost || !step ? 0 : { place: 0, words: 1, start: 2 }[step])
  const [at, reach] = useState(opens)
  const repeats = draft.repeat !== 'once'
  const start = useStart({ terms, firstAt, already, old, repeats, asked: at === 2 })
  const { starts, consent } = start
  const held = useRef<{ key: string; sent?: boolean } & Awaited<ReturnType<typeof storeGrid>>>(undefined)

  function finish() {
    if (!terms || (starts && !consent)) return
    const key = JSON.stringify(terms)
    let result: AreaSchedule | undefined
    command.run(
      async () => {
        // A repeated attempt changes the grid it already stored and never adds another one.
        if (held.current?.key !== key) {
          const next = await storeGrid(client, held.current?.item ?? old, terms)
          held.current = { key, item: next.item, settle: held.current?.settle ?? next.settle }
        }
        const { item, settle, sent } = held.current
        result = item
        // The answer to an earlier start may have got lost. Then the grid is no draft any more.
        const begun = sent && (await client.areaNow({ grid: item.id }, AbortSignal.timeout(20_000))).grid
        if (begun && begun.state !== 'draft') result = begun
        else if (starts && consent) {
          held.current.sent = true
          const { id, version } = item
          const started = await client.changeAreaSchedule({
            ...{ action: 'activate', id, version, firstAt, ...consent },
          })
          if (started.item && isGrid(started.item)) result = started.item
        }
        await settle()
        await cache.invalidateQueries({
          predicate: ({ queryKey }) => queryKey[5] === 'documents' || queryKey[5] === 'area-now',
        })
      },
      () => {
        if (result) saved(result, start.instant)
      },
    )
  }
  // Leaving the first step makes a chosen listing a business of this website. It costs nothing.
  const [adopting, settle] = useState<unknown>()
  function turned(at: number) {
    reach(at)
    if (word.trim()) {
      const result = addWords(draft.keywords, word)
      change({ keywords: result.words })
      if (!result.refused) type('')
    }
    const { business } = draft
    if (at > 0 && business && !business.saved) {
      settle(undefined)
      adopt(business)
        .then((stored) =>
          set((before) =>
            before.business?.key === business.key
              ? { ...before, business: { ...business, saved: stored } }
              : before,
          ),
        )
        .catch(settle)
    }
  }
  const settled = JSON.stringify(draft) === JSON.stringify(first) && !word.trim()
  const located = !!draft.center && (!maps || !!draft.business)
  return (
    <StepDialog
      wide
      title={title}
      close={close}
      closeLabel={t('close')}
      busy={command.busy}
      settled={settled}
      start={opens}
      turned={turned}
      steps={[
        {
          ...{ id: 'place', label: t(maps ? 'lrBusiness' : 'lrPlaceStep') },
          ready: located && !gone && (!maps || !!draft.business?.details.name.trim()),
          content: (
            <PlaceStep
              {...{ draft, surface, change, settings, show, edit }}
              twin={old || from ? undefined : twinOf(places, draft, surface)}
            >
              {maps ? (
                <BusinessStep {...{ draft, change, listings, gone }} />
              ) : (
                <PlaceSearch profiles value={draft} change={(chosen) => change(chosen ?? noPlace)} />
              )}
            </PlaceStep>
          ),
        },
        {
          ...{ id: 'words', label: t('lrKeywords') },
          ready: draft.keywords.length > 0 || word.trim().length > 0,
          content: (
            <WordsStep
              {...{ draft, surface, type }}
              text={word}
              change={(keywords) => change({ keywords })}
            />
          ),
        },
        {
          ...{ id: 'start', label: t(old ? 'lrPlanStep' : 'lrStart') },
          content: (go) => (
            <StartStep {...{ draft, surface, change, go }} daily={first.repeat === 'daily'} show={show}>
              {adopting === undefined ? (
                <PriceLine
                  {...start}
                  title={draft.business?.details.name ?? draft.location}
                  first={firstAt === null ? null : shortDay(firstAt, locale)}
                />
              ) : (
                <p role="alert">
                  <Refusal error={adopting} />
                </p>
              )}
              {command.error !== undefined && (
                <p role="alert">
                  <Refusal error={command.error} />
                </p>
              )}
            </StartStep>
          ),
        },
      ]}
      finish={{
        ...buttonOf(start, t),
        ready: !!terms && located && (!starts || !!consent),
        run: finish,
        ...(start.missing && { first: <MoreMoney quote={start.missing} /> }),
      }}
    />
  )
}

// The price is asked for where it is shown, and decides what the last button does.
function useStart({
  terms,
  firstAt,
  already,
  old,
  repeats,
  asked,
}: ReturnType<typeof planOf> & {
  old: AreaSchedule | undefined
  repeats: boolean
  asked: boolean
}) {
  const request: AreaPreviewInput | null = asked && terms ? { ...terms, centerConfirmed: true } : null
  const offer = usePlanOffer(request, already)
  // A changed grid without a rhythm is only stored. Its measurements start with their own button.
  const stored = !!old && !repeats
  // Without a price or enough balance a new grid is still kept, to be measured later.
  const short = offer.state === 'short'
  const later = !stored && (!old || old.state === 'draft') && (offer.state === 'unpriced' || short)
  const starts = !stored && !later
  return {
    ...{ offer, repeats, stored, later, starts, consent: consentOf(offer) },
    instant: starts && firstAt === null,
    missing: !stored && short ? offer.quote : undefined,
  }
}
function buttonOf(
  { offer, repeats, starts, instant, consent }: ReturnType<typeof useStart>,
  t: Translate,
) {
  const price = repeats ? offer.total : offer.run
  return {
    icon: instant ? ('refresh' as const) : ('check' as const),
    label:
      starts && consent && price
        ? t(instant ? 'lrMeasureFor' : 'lrSaveFor', { price })
        : t(instant ? 'lrMeasureNow' : 'lrSave'),
  }
}

// The place that is measured already, so nobody makes it twice by accident.
const twinOf = (places: readonly LocalOverviewPlace[], draft: PlanDraft, surface: LocalSurface) =>
  draft.center
    ? places.find((entry) =>
        surface === 'maps'
          ? !!draft.business?.saved && entry.business?.id === draft.business.saved.id
          : entry.location === draft.location && entry.market === draft.market,
      )
    : undefined

const noPlace = { location: '', note: '', home: null, center: null }

// Where to measure: the place or business, its points on the map and how they are measured.
function PlaceStep({
  draft,
  surface,
  change,
  settings,
  show,
  twin,
  edit,
  children,
}: Pick<LocalWindowProps, 'surface' | 'edit'> & {
  draft: PlanDraft
  change: Change
  settings: boolean
  show: (open: boolean) => void
  twin: LocalOverviewPlace | undefined
  children: ReactNode
}) {
  const { t } = usePage()
  const maps = surface === 'maps'
  const known = !maps || !!draft.business
  return (
    <div className="lr-window">
      {settings ? (
        <GridSettings {...{ draft, surface, change }} />
      ) : (
        <>
          {children}
          {known && <PlanMap draft={draft} change={change} />}
        </>
      )}
      {twin && !settings && (
        <p className="lr-say" role="status">
          <Icon name="info" /> {t('lrTwin', { name: placeTitle(twin) })}
          {edit && (
            <Button variant="link" onClick={() => edit(twin)}>
              {t('lrEdit')}
            </Button>
          )}
        </p>
      )}
      {known && <GridLine {...{ draft, surface, change }} open={settings} show={show} />}
      {!settings && !maps && <PlaceCredit />}
    </div>
  )
}

// Everything once more with the rhythm. The price stands below as the children.
function StartStep({
  draft,
  surface,
  change,
  daily,
  go,
  show,
  children,
}: {
  draft: PlanDraft
  surface: LocalSurface
  change: Change
  // Only a grid that was measured daily before keeps that choice.
  daily: boolean
  go: (step: number) => void
  show: (settings: boolean) => void
  children: ReactNode
}) {
  const { t } = usePage()
  const text = useGridText()
  const [first = t('lrNoneYet'), ...more] = draft.keywords
  const rows = [
    [
      surface === 'maps' ? 'lrBusiness' : 'lrPlaceStep',
      draft.business?.details.name ?? draft.location,
      draft.note,
      () => go(0),
    ],
    ['lrKeywords', more.length ? t('lrAndMore', { first, count: more.length }) : first, '', () => go(1)],
    [
      'lrMeasurement',
      text.points(draft),
      text.search(draft, surface),
      () => {
        show(true)
        go(0)
      },
    ],
  ] as const
  return (
    <div className="lr-set">
      <PlanMap draft={draft} />
      <div className="lr-sum">
        {rows.map(([name, value, note, open]) => (
          <div key={name} className="lr-sum-row">
            <span>{t(name)}</span>
            <span>
              <b>{value || '–'}</b>
              {note && <small>{note}</small>}
            </span>
            <Button
              variant="ghost"
              icon="edit"
              className="icon-only"
              aria-label={t('lrChangeNamed', { name: t(name) })}
              title={t('lrAdjust')}
              onClick={open}
            />
          </div>
        ))}
        <div className="lr-sum-row wide">
          <span>{t('lrRepeat')}</span>
          <Segments<Repeat>
            label={t('lrRepeat')}
            value={draft.repeat}
            change={(repeat) => change({ repeat })}
            options={[
              { value: 'once', label: t('lrOnce') },
              ...(daily ? [{ value: 'daily' as const, label: t('lrDaily') }] : []),
              { value: 'weekly', label: t('lrWeekly') },
              { value: 'monthly', label: t('lrMonthly') },
            ]}
          />
        </div>
        {children}
      </div>
    </div>
  )
}

function BusinessStep({
  draft,
  change,
  listings,
  gone,
}: {
  draft: PlanDraft
  change: Change
  listings: readonly MapsPlace[]
  gone: boolean
}) {
  const { t } = usePage()
  const { business } = draft
  const [open, choose] = useState(!business)
  // A link can lack the name. Then it is asked for.
  const [nameless, ask] = useState(false)
  const { data } = useBusinesses()
  if (open || !business || gone)
    return (
      <>
        {gone && business && (
          <p className="lr-say" role="status">
            <Icon name="warning" /> {t('amBusinessGone', { name: business.details.name })}
          </p>
        )}
        <BusinessPane
          market={draft.market}
          language={draft.language}
          listings={listings}
          choice={gone ? undefined : (business ?? undefined)}
          choose={(choice) => {
            const { details } = choice ?? {}
            const position = details?.position ?? null
            change({
              ...{ business: choice ?? null, home: position, center: position },
              ...{ location: details ? townOf(details) : '', note: details?.address ?? '' },
            })
            if (!choice) return
            ask(!choice.details.name.trim())
            choose(false)
          }}
        />
      </>
    )
  const other = () => {
    change({ business: null, home: null, center: null, location: '', note: '' })
    choose(true)
  }
  return (
    <div className="lr-find" data-sure="true">
      <span className="lr-chosen">
        <Icon name="done" />
        <b>{nameless ? t('lrLinkRead') : business.details.name}</b>
        {business.saved && (
          <RemoveSaved
            brief
            business={data?.items.find(({ id }) => id === business.saved?.id)}
            removed={other}
          />
        )}
        <Button
          variant="ghost"
          icon="close"
          className="icon-only"
          aria-label={t('lrOther')}
          title={t('lrOther')}
          onClick={other}
        />
      </span>
      {nameless && (
        <Field
          type="text"
          label={t('lrBusinessName')}
          maxLength={120}
          value={business.details.name}
          change={(name) =>
            change({ business: { ...business, details: { ...business.details, name } } })
          }
        />
      )}
      {!business.details.position && <WhereIsIt draft={draft} change={change} />}
    </div>
  )
}
// A link can name a business without its position.
function WhereIsIt({ draft, change }: { draft: PlanDraft; change: Change }) {
  const { t } = usePage()
  return (
    <div className="lr-where">
      <p className="sub">{t('lrNoPosition')}</p>
      <PlaceSearch
        value={{ location: draft.home ? draft.location : '', home: draft.home }}
        change={(place) => change(place ?? { home: null, center: null })}
      />
      <PlaceCredit />
    </div>
  )
}

function PriceLine({
  offer,
  title,
  repeats,
  stored,
  later,
  first,
}: {
  offer: PlanOffer
  title: string
  repeats: boolean
  // Only stored, nothing is bought.
  stored: boolean
  // Kept for a time when it can be bought.
  later: boolean
  first: string | null
}) {
  const { t } = usePage()
  const { state, quote, run, total, runs, own } = offer
  if (state === 'error')
    return (
      <div className="lr-price-line" role="alert">
        <Icon name="warning" />
        <span>
          <Refusal priced error={offer.error} />
        </span>
        <Button variant="link" icon="refresh" onClick={offer.renew}>
          {t('lrRenew')}
        </Button>
      </div>
    )
  if (!quote)
    return (
      <div className="lr-price-line">
        <Icon name="wallet" />
        <span>{t('lrPricing')}</span>
      </div>
    )
  if (state === 'unpriced')
    return (
      <div className="lr-price-line short" role="status">
        <Icon name="warning" />
        <span>
          <b>{t('lrUnpriced')}</b>
          {later && <small>{t('lrStoredLater')}</small>}
        </span>
      </div>
    )
  if (state === 'short' && !stored) return <ShortLine quote={quote} bare />
  if (state === 'expired')
    return (
      <div className="lr-price-line" role="status">
        <Icon name="clock" />
        <span>{t('lrExpired')}</span>
        <Button variant="link" icon="refresh" onClick={offer.renew}>
          {t('lrRenew')}
        </Button>
      </div>
    )
  return (
    <div className="lr-price-line">
      <Icon name="wallet" />
      <span>
        <Popover
          label={t('lrPriceDetails')}
          look="lr-price"
          face={
            <>
              <b>{t('lrLookupsFor', { count: quote.unitCount, price: run ?? '–' })}</b>
              <Icon name="info" />
            </>
          }
        >
          <div className="lr-price-details">
            <AreaQuoteView
              quote={quote}
              runs={runs}
              icon="place"
              title={title}
              detail={t('lrLookups', { count: quote.unitCount })}
            />
          </div>
        </Popover>
        <small>
          {!stored && repeats && t('lrRunsFor', { count: runs, price: total ?? '–' }) + ' '}
          {stored
            ? t('lrStoredOnly')
            : quote.simulated
              ? t('koSimulation')
              : viaConnect(quote.channel, false)
                ? t('lrConnectCharge')
                : t(own ? 'lrOwnCharge' : 'lrChargedOnly')}
          {first && ' ' + t('lrFirstOn', { date: first })}
        </small>
      </span>
    </div>
  )
}
