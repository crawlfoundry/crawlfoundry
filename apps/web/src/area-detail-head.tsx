import { useRef, type ReactNode } from 'react'
import { Button, Icon, Popover } from '@crawlfoundry/ui'
import type { LocalOverviewPlace, LocalOverviewRow } from '@crawlfoundry/contracts/documents'
import type { DetailProps } from './area-detail-data.ts'
import { distance } from './area-distance.ts'
import { MiniGrid } from './area-grid-map.tsx'
import { MeasureNow, RunProgress, useMeasureOffer } from './area-measure.tsx'
import { actionLooks, actionsOf, nextText, placeTitle } from './area-places.tsx'
import { averageLevel, countPoints, squareGrid, type Device } from './area-view.ts'
import { usePage } from './context.ts'

const closePop = (element: Element) => element.closest<HTMLElement>('[popover]')?.hidePopover()

// The button measures this keyword. Beside it stand all of them.
export function Measure({
  run,
  known,
  place,
  phrase,
  planned,
  edit,
}: Pick<DetailProps, 'run' | 'known' | 'place' | 'phrase' | 'edit'> & { planned: boolean }) {
  const { t } = usePage()
  const { schedule } = place
  const { devices = [], keywords = [] } = schedule?.config ?? {}
  if (run?.open) return <RunProgress run={run} />
  if (!schedule || !planned)
    return (
      <Button icon="plus" onClick={() => edit(place, 'words')}>
        {t('lrPlanHere')}
      </Button>
    )
  return (
    <MeasureOne
      key={schedule.id}
      {...{ schedule, phrase, devices, known }}
      beside={
        keywords.length > 1 && (
          <Popover
            label={t('lrMeasureMore')}
            look="lr-split-more"
            face={
              <>
                <span className="sr">{t('lrMeasureMore')}</span>
                <Icon name="expand" />
              </>
            }
          >
            <div className="lr-list">
              {[[phrase], keywords].map((choice) => (
                <MeasureChoice
                  key={choice.length}
                  schedule={schedule}
                  choice={{ keywords: choice, devices }}
                  label={
                    choice === keywords
                      ? t('lrMeasureEvery', { count: keywords.length })
                      : t('lrMeasureOnly', { phrase })
                  }
                />
              ))}
            </div>
          </Popover>
        )
      }
    />
  )
}
type Grid = NonNullable<LocalOverviewPlace['schedule']>
function MeasureOne({
  schedule,
  phrase,
  devices,
  known,
  beside,
}: {
  schedule: Grid
  phrase: string
  devices: Device[]
  known: boolean
  beside: ReactNode
}) {
  const { t } = usePage()
  const offer = useMeasureOffer(schedule, { keywords: [phrase], devices }, known)
  return <MeasureNow grid={schedule} offer={offer} label={t('lrMeasure')} beside={beside} />
}
function MeasureChoice({
  schedule,
  choice,
  label,
}: {
  schedule: Grid
  choice: { keywords: string[]; devices: Device[] }
  label: string
}) {
  const { t } = usePage()
  const offer = useMeasureOffer(schedule, choice, true)
  const row = useRef<HTMLDivElement>(null)
  const ready = offer.state === 'ready'
  return (
    <div className="lr-row" ref={row}>
      <Button
        review={offer.price ?? undefined}
        variant="ghost"
        disabled={!ready || offer.busy}
        onClick={() =>
          offer.buy(() => {
            if (row.current) closePop(row.current)
          })
        }
      >
        <span>
          <b>{label}</b>
        </span>
        <span className="sub">
          {ready
            ? t('lrAtMost', { price: offer.price ?? '' })
            : t(
                offer.state === 'pricing'
                  ? 'lrPricing'
                  : offer.state === 'short'
                    ? 'lrShort'
                    : 'lrUnpriced',
              )}
        </span>
      </Button>
    </div>
  )
}

function PickerFace({ title, sub }: { title: string; sub: string }) {
  return (
    <span>
      <b>{title}</b>
      <small>{sub}</small>
    </span>
  )
}
export function PlacePicker({ surface, place, places, plan, openPlace, edit, act, add }: DetailProps) {
  const { t, locale } = usePage()
  const maps = surface === 'maps'
  return (
    <Popover
      label={t(maps ? 'lrBusiness' : 'lrPlace') + ': ' + placeTitle(place)}
      look="lr-pick"
      face={
        <>
          <Icon name="place" />
          <PickerFace
            title={placeTitle(place)}
            sub={t('lrRadiusPoints', {
              radius: distance(place.radiusM, locale),
              count: place.points,
            })}
          />
          <Icon name="expand" />
        </>
      }
    >
      <div className="lr-list">
        {places.map((entry) => (
          <div key={entry.key} className="lr-row" data-on={entry.key === place.key}>
            <Button
              variant="ghost"
              icon="place"
              onClick={(event) => {
                closePop(event.currentTarget)
                openPlace(entry)
              }}
            >
              <PickerFace title={placeTitle(entry)} sub={nextText(entry, t, locale)} />
            </Button>
            {plan && (
              <>
                <Button
                  variant="ghost"
                  icon="edit"
                  className="icon-only"
                  aria-label={t('lrEditNamed', { name: placeTitle(entry) })}
                  title={t('lrEdit')}
                  disabled={!!entry.schedule?.running}
                  onClick={(event) => {
                    closePop(event.currentTarget)
                    edit(entry)
                  }}
                />
                {actionsOf(entry.schedule).map((action) => {
                  const [icon, label] = actionLooks[action]
                  return (
                    <Button
                      key={action}
                      variant="ghost"
                      icon={icon}
                      className="icon-only"
                      aria-label={t(label) + ': ' + placeTitle(entry)}
                      title={t(label)}
                      onClick={(event) => {
                        closePop(event.currentTarget)
                        act(entry, action)
                      }}
                    />
                  )
                })}
              </>
            )}
          </div>
        ))}
      </div>
      {plan && (
        <div className="lr-pop-foot">
          <Button
            variant="ghost"
            icon="plus"
            onClick={(event) => {
              closePop(event.currentTarget)
              add()
            }}
          >
            {t(maps ? 'lrAddBusiness' : 'lrAddPlace')}
          </Button>
        </div>
      )}
    </Popover>
  )
}
export function KeywordPicker({
  surface,
  place,
  phrase,
  list,
  sub,
  plan,
  openRow,
  edit,
}: DetailProps & { list: readonly LocalOverviewRow[]; sub: string }) {
  const { t, locale } = usePage()
  const maps = surface === 'maps'
  const square = squareGrid(place.schedule?.config.grid, place.points)
  return (
    <Popover
      label={t('lrKeyword') + ': ' + phrase}
      look="lr-pick"
      face={
        <>
          <Icon name="search" />
          <PickerFace title={phrase} sub={sub} />
          <Icon name="expand" />
        </>
      }
    >
      <div className="lr-list lr-scroll">
        {list.map((row) => {
          const counts = row.points.length ? countPoints(row.points, surface) : null
          const average = counts?.average ?? null
          return (
            <div key={row.phrase} className="lr-row" data-on={row.phrase === phrase}>
              <Button
                variant="ghost"
                onClick={(event) => {
                  closePop(event.currentTarget)
                  openRow(row)
                }}
              >
                <MiniGrid points={row.points} square={square} />
                <PickerFace
                  title={row.phrase}
                  sub={
                    counts
                      ? t(maps ? 'lrPointsFound' : 'lrPointsFront', {
                          count: counts.front,
                          total: counts.measured,
                        })
                      : t('lrNotMeasured')
                  }
                />
                <strong className={average === null ? 'sub' : 'lr-' + averageLevel(average)}>
                  {average === null
                    ? '–'
                    : average.toLocaleString(locale, {
                        minimumFractionDigits: 1,
                        maximumFractionDigits: 1,
                      })}
                </strong>
              </Button>
            </div>
          )
        })}
      </div>
      {plan && (
        <div className="lr-pop-foot">
          <Button
            variant="ghost"
            icon="plus"
            onClick={(event) => {
              closePop(event.currentTarget)
              edit(place, 'words')
            }}
          >
            {t('lrAddKeyword')}
          </Button>
        </div>
      )}
    </Popover>
  )
}
