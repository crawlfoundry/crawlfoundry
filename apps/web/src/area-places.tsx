import { useState, type ReactNode } from 'react'
import { ActionMenu, Button, Dialog, Icon, Loading, type SymbolName } from '@crawlfoundry/ui'
import type { AreaSchedule, LocalOverviewPlace, LocalSurface } from '@crawlfoundry/contracts/documents'
import { useQuery } from '@tanstack/react-query'
import { resumeDate } from './area-draft.ts'
import { MoreMoney, Refusal } from './area-measure.tsx'
import { areaAmounts } from './area-quote-data.ts'
import { AreaQuoteView } from './area-quote.tsx'
import { startsNow } from './area-run.tsx'
import { frontOf, placeCode } from './area-view.ts'
import { usePage } from './context.ts'
import { useCommand, useExpired } from './evidence.tsx'
import type { Translate } from './messages.ts'
import { Spark } from './area-spark.tsx'
import { useBinned } from './trash-api.ts'

export const placeTitle = ({ business, location }: Pick<LocalOverviewPlace, 'business' | 'location'>) =>
  business?.name ?? location

export const shortDay = (at: number | string, locale: string) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(
    typeof at === 'string' ? Date.parse(at) : at,
  )

// When the next measurement comes, or why none does.
export function nextText({ schedule, measured }: LocalOverviewPlace, t: Translate, locale: string) {
  switch (schedule?.state) {
    case 'active':
      return schedule.nextAt === null
        ? t('lrNoPlan')
        : startsNow(schedule)
          ? t('lrStarting')
          : t('lrNextAt', { date: shortDay(schedule.nextAt, locale) })
    case 'paused':
      return t('lrPaused')
    case 'blocked':
      return t('lrBlocked')
    case 'draft':
      return t(measured ? 'lrNoPlan' : 'lrNotStarted')
    case 'complete':
    case 'ended':
    case undefined:
      return t('lrNoPlan')
  }
}

// Change of points or positions as the chip of the product. Zero says so as well.
export function Change({ value, digits = 0, hint }: { value: number; digits?: number; hint: string }) {
  const { locale } = usePage()
  const rounded = Number(value.toFixed(digits))
  const text = Math.abs(rounded).toLocaleString(locale, {
    ...{ minimumFractionDigits: digits, maximumFractionDigits: digits },
  })
  return (
    <span
      className={'monitor-delta ' + (rounded > 0 ? 'up' : rounded < 0 ? 'down' : 'flat')}
      title={hint}
    >
      {rounded !== 0 && <Icon name={rounded > 0 ? 'up' : 'down'} />}
      {rounded === 0 && '±'}
      {text}
    </span>
  )
}

type Place = LocalOverviewPlace
export type PlaceAct = (place: Place) => void
export function PlaceCards({
  places,
  surface,
  chosen,
  choose,
  add,
  edit,
  act,
}: {
  places: readonly Place[]
  surface: LocalSurface
  // The code of the chosen place.
  chosen: string
  choose: PlaceAct
  // Only for people who plan measurements.
  add?: (() => void) | undefined
  edit?: PlaceAct | undefined
  act: (place: Place, action: PlaceAction) => void
}) {
  const { t } = usePage()
  return (
    <ul className="lr-places" data-count={Math.min(places.length, 4)} data-plan={!!add}>
      {places.map((place) => (
        <PlaceCard
          key={place.key}
          {...{ place, surface, choose, edit, act }}
          on={placeCode(place.key) === chosen}
          only={places.length === 1}
        />
      ))}
      {add && (
        <li>
          <Button className="lr-place-add" icon="plus" onClick={add}>
            {t(surface === 'maps' ? 'lrBusiness' : 'lrPlace')}
          </Button>
        </li>
      )}
    </ul>
  )
}

function PlaceCard({
  place,
  surface,
  on,
  only,
  choose,
  edit,
  act,
}: {
  place: Place
  surface: LocalSurface
  on: boolean
  only: boolean
  choose: PlaceAct
  edit: PlaceAct | undefined
  act: (place: Place, action: PlaceAction) => void
}) {
  const { t, locale } = usePage()
  const { figures, change, schedule } = place
  const front = figures && frontOf(figures, surface, place.depth)
  const line = place.course.flatMap(({ share }) => (share === null ? [] : [share]))
  const name = placeTitle(place)
  return (
    <li className="panel lr-place" data-on={on}>
      <Button
        variant="ghost"
        className="lr-place-main"
        aria-pressed={on}
        disabled={only}
        onClick={() => choose(place)}
      >
        <span className="lr-place-name">
          <Icon name="place" />
          <b>{name}</b>
        </span>
        <span className="lr-place-value">
          {schedule?.running ? (
            <em>{t('lrMeasuring')}</em>
          ) : figures ? (
            <>
              <strong>{front}</strong>
              <em>{t(surface === 'maps' ? 'lrOfFound' : 'lrOfFront', { count: figures.measured })}</em>
              {change && <Change value={change.points} hint={t('lrSinceLast')} />}
            </>
          ) : (
            <em>{t('lrNotMeasured')}</em>
          )}
        </span>
      </Button>
      {line.length > 2 && (
        <Spark values={line} label={t('lrCourseOf', { name })} floor={0} ceiling={1} />
      )}
      <div className="lr-place-foot">
        <span>{nextText(place, t, locale)}</span>
        {edit && (
          <span>
            <Button
              variant="ghost"
              icon="edit"
              className="icon-only"
              disabled={!!schedule?.running}
              aria-label={t('lrEditNamed', { name })}
              title={t(schedule?.running ? 'lrEditLater' : 'lrEdit')}
              onClick={() => edit(place)}
            />
            <ActionMenu
              label={t('lrActionsOf', { name })}
              hint={t('lrMore')}
              items={actionsOf(schedule).map((id) => ({
                ...{ id, label: t(actionLooks[id][1]), icon: actionLooks[id][0] },
                ...{ danger: id === 'remove', act: () => act(place, id) },
              }))}
            />
          </span>
        )}
      </div>
    </li>
  )
}

// Pause, go on and remove. Going on asks for the price again.
export type PlaceAction = 'pause' | 'resume' | 'remove'
export const actionLooks = {
  pause: ['pause', 'lrPause'],
  resume: ['play', 'lrResume'],
  remove: ['trash', 'lrRemovePlace'],
} as const
export function actionsOf(schedule: AreaSchedule | null): PlaceAction[] {
  if (!schedule) return []
  const { state } = schedule
  return [
    ...(state === 'active' ? (['pause'] as const) : []),
    ...((state === 'paused' || state === 'blocked') && schedule.canResume ? (['resume'] as const) : []),
    ...(schedule.running ? [] : (['remove'] as const)),
  ]
}

// The windows belong to the page, so they stay when the list they were opened from closes.
export function usePlaceActions(places: readonly Place[] | undefined) {
  const { t, client } = usePage()
  const binned = useBinned()
  const [aimed, aim] = useState<{ name: string; schedule: AreaSchedule; action: PlaceAction }>()
  // The page can learn about a newer state while the question stands.
  const now = places?.find(({ schedule }) => schedule?.id === aimed?.schedule.id)?.schedule
  const target = aimed && { ...aimed, schedule: now ?? aimed.schedule }
  const command = useCommand()
  const close = () => aim(undefined)
  const name = target?.name ?? ''
  function act(place: Place, action: PlaceAction) {
    const { schedule } = place
    if (!schedule || command.busy) return
    command.dismiss()
    aim({ name: placeTitle(place), schedule, action })
    if (action === 'pause')
      command.run(
        () => client.changeAreaSchedule({ action: 'pause', id: schedule.id, version: schedule.version }),
        close,
      )
  }
  // Bought dates end first. What is left of the grid goes to the trash.
  function remove({ id, version, state, admitted }: AreaSchedule) {
    command.run(
      async () => {
        const over = state === 'ended' || state === 'complete' || state === 'draft'
        const ended =
          over || (state !== 'active' && !admitted)
            ? undefined
            : (await client.changeAreaSchedule({ action: 'end', id, version })).item
        await client.changeAreaSchedule({ action: 'delete', id, version: ended?.version ?? version })
      },
      () => {
        close()
        binned({ kind: 'local.grid', items: [id], name })
      },
    )
  }
  const failure = command.error !== undefined && <Refusal error={command.error} />
  const windows = target && (
    <>
      {target.action === 'remove' && (
        <Dialog
          title={t('lrRemoveTitle', { name })}
          closeLabel={t('close')}
          close={close}
          dismissible={!command.busy}
        >
          <div className="stack compact">
            <p>{t('lrRemoveText')}</p>
            {failure && <p role="alert">{failure}</p>}
            <div className="actions end">
              <Button disabled={command.busy} onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                icon="trash"
                disabled={command.busy}
                onClick={() => remove(target.schedule)}
              >
                {t('lrRemove')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {target.action === 'resume' && (
        <ResumeWindow schedule={target.schedule} name={name} close={close} />
      )}
      {target.action === 'pause' && failure && (
        <Toast close={close} icon="warning">
          {failure}
        </Toast>
      )}
    </>
  )
  return { act, windows }
}

// One line at the lower edge that says what just happened.
export function Toast({
  icon,
  close,
  children,
}: {
  icon: SymbolName
  close: () => void
  children: ReactNode
}) {
  const { t } = usePage()
  return (
    <div className="kd-toasts" role="status">
      <div className="kd-toast">
        <Icon name={icon} />
        <span>{children}</span>
        <Button
          variant="ghost"
          icon="close"
          className="icon-only"
          aria-label={t('close')}
          onClick={close}
        />
      </div>
    </div>
  )
}

function ResumeWindow({
  schedule,
  name,
  close,
}: {
  schedule: AreaSchedule
  name: string
  close: () => void
}) {
  const { t, locale, client, generation, site, linked } = usePage()
  const command = useCommand(schedule.id)
  // Only reopening the window or an expired price may ask for another offer.
  const query = useQuery({
    queryKey: [
      ...['area-resume-quote', generation, site.workspaceId, site.accessRevision],
      ...[schedule.id, schedule.version],
    ],
    ...{ staleTime: Infinity, gcTime: 0, retry: false },
    ...{ refetchOnWindowFocus: false, refetchOnReconnect: false },
    queryFn: () =>
      client.previewAreaSchedule({
        ...{ resume: { id: schedule.id, version: schedule.version }, centerConfirmed: true },
        ...{ config: schedule.config, cadence: schedule.cadence, maximumRuns: schedule.maximumRuns },
        ...{ capPerRunCents: schedule.capPerRunCents, capTotalCents: schedule.capTotalCents },
      }),
  })
  const quote = query.data
  const expired = useExpired(quote?.validUntil ?? Infinity)
  const runs = Math.max(0, schedule.maximumRuns - schedule.admitted)
  const total = quote?.priced ? areaAmounts(quote, linked, locale, runs).total : null
  const ready = quote?.offerId && quote.reason === null && total !== null && !expired
  function resume() {
    if (!quote?.offerId || quote.priceVersion === null) return
    if (quote.maximumCents === null || quote.totalCents === null) return
    const terms = {
      ...{ id: schedule.id, version: schedule.version, offerId: quote.offerId },
      ...{ maximumRuns: schedule.maximumRuns, priceVersion: quote.priceVersion },
      ...{ maximumCents: quote.maximumCents, totalCents: quote.totalCents },
      ...{ externalUsd: quote.externalUsd, totalExternalUsd: quote.totalExternalUsd },
    }
    command.run(
      () =>
        client.changeAreaSchedule({
          ...{ action: 'resume', ...terms, confirmed: true },
          resumeAt: resumeDate(schedule, Date.now()),
        }),
      close,
    )
  }
  const again = () => {
    command.dismiss()
    query.refetch().catch(() => undefined)
  }
  const failure: unknown = command.error ?? (query.isError ? query.error : undefined)
  return (
    <Dialog
      title={t('lrResumeTitle', { name })}
      closeLabel={t('close')}
      close={close}
      dismissible={!command.busy}
    >
      <div className="stack compact">
        {quote ? (
          <AreaQuoteView
            quote={quote}
            runs={runs}
            icon="place"
            title={name}
            detail={t('lrLookups', { count: quote.unitCount })}
          />
        ) : (
          failure === undefined && <Loading label={t('lrPricing')} />
        )}
        {failure !== undefined && (
          <p role="alert">
            <Refusal priced error={failure} />
          </p>
        )}
        <div className="actions end">
          <Button disabled={command.busy} onClick={close}>
            {t('cancel')}
          </Button>
          {quote?.reason === 'balance' ? (
            <MoreMoney quote={quote} />
          ) : failure !== undefined || expired ? (
            <Button variant="primary" icon="refresh" disabled={query.isFetching} onClick={again}>
              {t('lrRenew')}
            </Button>
          ) : (
            <Button
              variant="primary"
              icon={command.busy ? 'loading' : 'play'}
              disabled={!ready || command.busy}
              onClick={resume}
            >
              {total === null ? t('lrResume') : t('lrResumeFor', { price: total })}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
