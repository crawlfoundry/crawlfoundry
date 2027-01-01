import { ToolButton } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { Locale } from './messages.ts'
import { priceText, type Measure, type Price } from './rankings-measure.tsx'

// The widest note of the button. Every other one stays as short, so the tabs keep their room.
const widest: Price = { cents: 8888, about: false }

// Beside the icon a price loses its "about" and from 100 euro on its cents, always rounded up.
// The tip names it in full.
const short = ({ cents }: Price, locale: Locale) =>
  (cents < 10000 ? cents / 100 : Math.ceil(cents / 100)).toLocaleString(locale, {
    ...{ style: 'currency', currency: 'EUR' },
    ...(cents >= 10000 && { maximumFractionDigits: 0 }),
  })

// Whoever listens hears the "about" that finds no room.
function Shown({ price }: { price: Price }) {
  const { t, locale } = usePage()
  const seen = short(price, locale)
  const full = priceText(price, locale, t)
  if (seen === full) return seen
  return (
    <>
      <span className="sr">{full}</span>
      <span aria-hidden="true">{seen}</span>
    </>
  )
}

// Two numbers while they are short, else the share.
function far({ done, total }: { done: number; total: number }, locale: Locale) {
  return total < 100
    ? done.toLocaleString(locale) + ' / ' + total.toLocaleString(locale)
    : (Math.floor((100 * done) / total) / 100).toLocaleString(locale, { style: 'percent' })
}

// Measuring from the page head. One button with one width stands there from the first moment on:
// before its price is known, with the price, while a purchase or a measurement runs and after a
// failure. Only a purchase or a measurement turns the wheel, never a figure that is still read.
export function MeasureButton({
  measure,
  matches,
  filtered,
  price,
  listFailed,
  priceFailed,
  buy,
  watch,
}: {
  measure: Measure
  // How many keywords it measures. Undefined until the list is here.
  matches: number | undefined
  filtered: boolean
  // The last price of exactly these keywords.
  price: Price | undefined
  // The filtered list or the price could not be read.
  listFailed: boolean
  priceFailed: boolean
  buy: () => void
  // Opens the measurement under way.
  watch: () => void
}) {
  const { t, locale } = usePage()
  const room = short(widest, locale)
  if (measure.known && !measure.enabled)
    return (
      <ToolButton
        icon="plug"
        label={t('rkSetup')}
        room={room}
        note={<span aria-hidden="true">–</span>}
        onClick={buy}
      />
    )
  if (measure.progress) {
    const { done, total } = measure.progress
    return (
      <ToolButton
        icon="loading"
        aria-haspopup="dialog"
        label={done ? t('rkRunningDone', { done, total }) : t('rkRunning', { count: total })}
        room={room}
        note={far(measure.progress, locale)}
        onClick={watch}
      />
    )
  }
  if (measure.missing > 0)
    return (
      <ToolButton
        icon="refresh"
        label={t('rkRetry', { count: measure.missing })}
        room={room}
        note={measure.missing.toLocaleString(locale)}
        busy={measure.busy}
        disabled={!measure.allowed}
        onClick={() => measure.start.retry()}
      />
    )
  const failed = priceFailed || (filtered && listFailed)
  const none = matches === 0 || failed || (measure.known ? !measure.allowed : !!measure.orderError)
  const some = filtered && matches !== undefined
  const label = some ? t('rkMeasureMatches', { count: matches }) : t('rkMeasure')
  return (
    <ToolButton
      review={price && priceText(price, locale, t)}
      icon="refresh"
      label={label}
      hint={[
        some ? t('rkMeasureMatchesHint', { count: matches }) : label,
        ...(price && !none ? [priceText(price, locale, t)] : []),
      ].join(' · ')}
      room={room}
      note={none ? '–' : price && <Shown price={price} />}
      busy={measure.busy}
      disabled={!measure.allowed || !matches}
      onClick={buy}
    />
  )
}
