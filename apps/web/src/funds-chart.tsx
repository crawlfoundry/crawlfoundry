import { useState, type KeyboardEvent } from 'react'
import type { SpendingReport, SpendSum } from '@crawlfoundry/contracts/spending-report'
import { Button, Placed, Share, SiteMark } from '@crawlfoundry/ui'
import {
  axis,
  course,
  dayText,
  mark,
  monthText,
  share,
  show,
  size,
  type SpendPart,
  type Unit,
} from './funds-data.ts'
import type { Locale, Translate } from './messages.ts'
import { euro, SupplierAmount, unitPrice } from './order-money.tsx'

type Props = {
  report: SpendingReport
  parts: SpendPart[]
  unit: Unit
  title: string
  // The chosen part of the breakdown. The others step back.
  chosen: string | undefined
  day: string | undefined
  choose: (day: string | undefined) => void
  t: Translate
  locale: Locale
}
// A tooltip or label names this many parts, the rest is counted.
const named = 8

// One bar per day, split by tool or website. Each bar filters the job list. Below it
// the running total of the month against its limit, on the same days.
export function SpendingChart({ report, parts, unit, title, chosen, day, choose, t, locale }: Props) {
  const { days } = report
  const [look, setLook] = useState<number>()
  const [stop, setStop] = useState(days.length - 1)
  const { top, marks } = axis(Math.max(...days.map((item) => size(item, unit))), unit)
  const picked = days.findIndex((item) => item.date === day)
  const shown = look === undefined ? undefined : days[look]
  const count = (jobs: number) => (jobs ? t('fundsCount', { count: jobs }) : t('fundsNoCount'))
  function on(date: string) {
    const list = parts.flatMap((part) => {
      const sum = part.days.get(date)
      return sum && size(sum, unit) > 0 ? [{ part, sum }] : []
    })
    return { list, further: Math.max(0, list.length - named) }
  }
  function move(event: KeyboardEvent<HTMLButtonElement>, i: number) {
    if (event.key === 'Escape') setLook(undefined)
    const target = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: days.length - 1 }[event.key]
    if (target === undefined || !days[target]) return
    event.preventDefault()
    setStop(target)
    const next = event.currentTarget.parentElement?.children[target]
    if (next instanceof HTMLElement) next.focus()
  }
  const tipAmount = (item: SpendSum) => {
    const text = show(item, unit, locale, report.eurPerUsd)
    return unit === 'usd' && report.eurPerUsd ? text + ' · ' + unitPrice(item.usd, locale) : text
  }
  function describe(item: SpendingReport['days'][number]) {
    const { list, further } = on(item.date)
    return [
      dayText(item.date, locale, 'weekday'),
      ...(unit === 'jobs' ? [] : [tipAmount(item)]),
      count(item.jobs),
      ...list.slice(0, named).map(({ part, sum }) => part.name + ' ' + tipAmount(sum)),
      ...(further ? [t('fundsFurther', { count: further })] : []),
    ].join(', ')
  }
  return (
    <div className="fd-chart" data-chosen={picked >= 0 || undefined}>
      <div className="fd-scale" aria-hidden="true">
        {marks.map((value) => {
          const label = mark(value, unit, locale, report.eurPerUsd)
          return (
            <span key={value}>
              {label.text}
              <i>{label.unit}</i>
            </span>
          )
        })}
      </div>
      <div className="fd-area" onPointerLeave={() => setLook(undefined)}>
        <div className="fd-lines" aria-hidden="true">
          {marks.map((value) => (
            <i key={value} />
          ))}
        </div>
        <div className="fd-bars" role="group" aria-label={t('fundsChart', { title })}>
          {days.map((item, i) => (
            <Button
              key={item.date}
              variant="ghost"
              tabIndex={i === stop ? 0 : -1}
              aria-pressed={i === picked}
              aria-disabled={!item.jobs || undefined}
              aria-label={describe(item)}
              onPointerEnter={() => setLook(i)}
              onFocus={() => {
                setLook(i)
                setStop(i)
              }}
              onBlur={() => setLook(undefined)}
              onKeyDown={(event) => move(event, i)}
              onClick={() => {
                if (item.jobs) choose(i === picked ? undefined : item.date)
              }}
            >
              {on(item.date).list.map(({ part, sum }) => (
                <Share
                  key={part.id}
                  size="height"
                  value={(100 * size(sum, unit)) / top}
                  className={
                    'fd-bar fd-tone-' +
                    part.tone +
                    (chosen !== undefined && chosen !== part.id ? ' dim' : '')
                  }
                />
              ))}
              {item.jobs > 0 && size(item, unit) === 0 && <span className="fd-bar fd-free" />}
            </Button>
          ))}
        </div>
        {shown && look !== undefined && (
          <Placed
            x={(look + 0.5) / days.length}
            y={0}
            role="tooltip"
            className={'fd-tip' + (look >= days.length / 2 ? ' before' : '')}
          >
            <strong>{dayText(shown.date, locale, 'weekday')}</strong>
            {unit !== 'jobs' && shown.jobs > 0 && (
              <span>
                {t('fundsSpending')} <b>{tipAmount(shown)}</b>
              </span>
            )}
            {on(shown.date)
              .list.slice(0, named)
              .map(({ part, sum }) => (
                <span key={part.id}>
                  <i className={'fd-dot fd-tone-' + part.tone} />
                  <span className="truncate">{part.name}</span>
                  <b>{tipAmount(sum)}</b>
                </span>
              ))}
            {on(shown.date).further > 0 && (
              <span>{t('fundsFurther', { count: on(shown.date).further })}</span>
            )}
            <span>{count(shown.jobs)}</span>
          </Placed>
        )}
      </div>
      <div className="fd-days" aria-hidden="true">
        {days.map((item, i) => {
          const last = i === days.length - 1
          return (
            (last || i % 7 === 1) && (
              <Placed
                key={item.date}
                x={last ? 1 : (i + 0.5) / days.length}
                y={0}
                className={last ? 'last' : ''}
              >
                {last ? t('fundsToday') : dayText(item.date, locale)}
              </Placed>
            )
          )
        })}
      </div>
      {unit !== 'jobs' && <Course report={report} look={look} t={t} locale={locale} />}
    </div>
  )
}

// Always in euros, as the limit is.
function Course({
  report,
  look,
  t,
  locale,
}: Pick<Props, 'report' | 't' | 'locale'> & { look: number | undefined }) {
  const run = course(report)
  if (!run) return null
  const { days } = report
  const { from, before, totals, maximum, reserved, taken } = run
  const month = monthText(days.at(-1)?.date ?? '', locale)
  const top = Math.max(1, maximum, taken)
  const y = (cents: number) => 100 - (100 * cents) / top
  const line = `M${from} ${y(before)} ` + totals.map((c, i) => `L${from + i + 1} ${y(c)}`).join(' ')
  const past = look === undefined || look === days.length - 1 ? undefined : totals[look - from]
  const whole = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  })
  return (
    <>
      <div className="fd-course-head">
        <strong>{t('fundsCourse', { month })}</strong>
        <span>
          <i aria-hidden="true" />
          {t('fundsMonthLimit', { amount: euro(maximum, locale) })}
        </span>
      </div>
      <div className="fd-scale" aria-hidden="true">
        <span>{whole.format(top / 100)}</span>
        <span>{whole.format(0)}</span>
      </div>
      <div
        className="fd-course"
        role="img"
        aria-label={
          t('fundsCourse', { month }) +
          ': ' +
          t('fundsTakenOf', { amount: euro(taken, locale), maximum: euro(maximum, locale) })
        }
      >
        {from > 0 && <Share className="fd-before" value={(100 * from) / days.length} />}
        {from > 3 && (
          <Placed x={from / 2 / days.length} y={0.5} className="fd-last-month">
            {t('fundsLastMonth')}
          </Placed>
        )}
        <svg viewBox={`0 0 ${days.length} 100`} preserveAspectRatio="none" aria-hidden="true">
          <path className="fd-ground" d={`${line} L${days.length} 100 L${from} 100 Z`} />
          <rect
            className="fd-held"
            x={days.length - 1}
            width="1"
            y={y(taken)}
            height={(100 * reserved) / top}
          />
          <path className="fd-line" d={line} />
          <path className="fd-limit" d={`M${from} ${y(maximum)} H${days.length}`} />
          {look !== undefined && <path className="fd-plumb" d={`M${look + 0.5} 0 V100`} />}
        </svg>
        <Placed x={1} y={Math.max(0.35, y(taken) / 100)} className="fd-stand">
          {past === undefined
            ? t('fundsTaken', { amount: euro(taken, locale) })
            : dayText(days[look!]!.date, locale) + ': ' + euro(past, locale)}
        </Placed>
      </div>
    </>
  )
}

// More rows scroll, so the breakdown never outgrows the chart beside it.
const visible = 6

// One list of the breakdown. A row filters the bars and the jobs.
export function Breakdown({
  report,
  title,
  parts,
  total,
  unit,
  active,
  chosen,
  choose,
  locale,
}: Pick<Props, 'report' | 'parts' | 'unit' | 'chosen' | 'locale'> & {
  title: string
  total: number
  active: boolean
  choose: (id: string) => void
}) {
  // The report orders by the balance first, the list by the currency it shows.
  const rows = parts.toSorted(
    (a, b) => Number(a.fixed) - Number(b.fixed) || size(b, unit) - size(a, unit),
  )
  const largest = Math.max(...parts.map((part) => size(part, unit)))
  return (
    <div className="fd-split">
      <h3>{title}</h3>
      <ul data-long={parts.length > visible || undefined}>
        {rows.map((part) => {
          const value = size(part, unit)
          const content = (
            <>
              {part.domain ? (
                <SiteMark domain={part.domain} />
              ) : (
                <i className={'fd-dot fd-tone-' + part.tone} />
              )}
              <span className="truncate">{part.name}</span>
              <strong>
                {unit === 'usd' ? (
                  <SupplierAmount value={part.usd} rate={report.eurPerUsd} workspaceId={null} />
                ) : (
                  show(part, unit, locale)
                )}
              </strong>
              <span className="fd-share">{share(value, total, locale)}</span>
              <span className="fd-track" aria-hidden="true">
                <Share
                  className={'fd-tone-' + (active ? part.tone : 'other')}
                  value={largest ? (100 * value) / largest : 0}
                />
              </span>
            </>
          )
          return (
            <li key={part.id}>
              {part.fixed ? (
                <div className="fd-part">{content}</div>
              ) : (
                <Button
                  variant="ghost"
                  className={'fd-part' + (chosen !== undefined && chosen !== part.id ? ' dim' : '')}
                  title={part.note}
                  aria-pressed={chosen === part.id}
                  onClick={() => choose(part.id)}
                >
                  {content}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
