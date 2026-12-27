import { Button } from '@crawlfoundry/ui'
import { noReading, slots, type DetailProps, type Entry } from './area-detail-data.ts'
import { MiniGrid } from './area-grid-map.tsx'
import { shortDay } from './area-places.tsx'
import { countPoints, type Spot } from './area-view.ts'
import { usePage } from './context.ts'

// The last measurements as small grids, oldest first, and the next one.
export function Strip({
  surface,
  doc,
  place,
  plan,
  entries,
  live,
  total,
  at,
  turn,
  square,
  openDocument,
  edit,
}: DetailProps & {
  entries: readonly Entry[]
  live: readonly Spot[] | undefined
  total: number
  at: number
  turn: (at: number) => void
  square: boolean
}) {
  const { t, locale } = usePage()
  const last = Math.max(0, Math.ceil(total / slots) - 1)
  const many = total > slots
  const { schedule } = place
  const next = schedule?.state === 'active' ? schedule.nextAt : null
  const number = (value: number | null) =>
    value === null
      ? '–'
      : value.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const future = Array.from({ length: entries[0]?.spots.length ?? place.points }, () => noReading)
  // Another page starts at its newest end, so the arrows always stay in place.
  const go = (to: number) => turn(Math.min(last, Math.max(0, to)))
  const exact = (time: number) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' }).format(time)
  return (
    <div className="lr-strip" role="group" aria-label={t('lrMeasurements')}>
      {many && (
        <Button
          variant="ghost"
          icon="left"
          className="icon-only"
          aria-label={t('lrOlder')}
          title={t('lrOlder')}
          disabled={at >= last}
          onClick={() => go(at + 1)}
        />
      )}
      {entries.toReversed().map((entry) => {
        const counts = countPoints(entry.spots, surface)
        return (
          <Button
            key={entry.id}
            variant="ghost"
            aria-pressed={!live && entry.id === doc?.id}
            title={exact(entry.at)}
            onClick={() => openDocument(entry.id)}
          >
            <MiniGrid points={entry.spots} square={square} />
            <span>
              <b>{number(counts.average)}</b>
              <small>{shortDay(entry.at, locale)}</small>
            </span>
          </Button>
        )
      })}
      {live && at === 0 && (
        <Button variant="ghost" aria-pressed>
          <MiniGrid points={live} square={square} />
          <span>
            <b>{number(countPoints(live, surface).average)}</b>
            <small>{t('lrRunningShort')}</small>
          </span>
        </Button>
      )}
      {at === 0 && !live && plan && (
        <Button
          variant="ghost"
          className="lr-planned"
          title={t(next === null ? 'lrRepeatHint' : 'lrNextHint')}
          onClick={() => edit(place, 'start')}
        >
          <MiniGrid points={future} square={square} />
          <span>
            <b>{t(next === null ? 'lrMonthly' : 'lrPlanned')}</b>
            <small>{next === null ? t('lrKeepMeasuring') : shortDay(next, locale)}</small>
          </span>
        </Button>
      )}
      {many && (
        <Button
          variant="ghost"
          icon="right"
          className="icon-only"
          aria-label={t('lrNewer')}
          title={t('lrNewer')}
          disabled={at === 0}
          onClick={() => go(at - 1)}
        />
      )}
    </div>
  )
}
