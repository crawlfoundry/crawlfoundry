import type { ReactNode } from 'react'
import type { Shell } from './context.ts'
import { euro } from './order-money.tsx'
import './balance-course.css'

// How a top-up changes the balance: before, after and its parts as one bar. The window after a
// payment shows what the server booked, the window before it what the chosen amount adds.
export function BalanceCourse({
  kind,
  from,
  to,
  credited,
  bonus,
  filled = [1, 1],
  notes,
  children,
  t,
  locale,
}: Pick<Shell, 't' | 'locale'> & {
  // What the two figures count. owed: a debt takes its share, so the parts do not add up.
  kind: 'available' | 'balance' | 'owed'
  from: number
  to: number
  credited: number
  bonus: number
  // How far the top-up and its bonus have arrived.
  filled?: [number, number]
  notes: (string | false)[]
  children?: ReactNode
}) {
  const euros = (cents: number) => euro(cents, locale)
  const [first, second] = filled
  const added = credited + bonus
  const risen = added ? (credited * first + bonus * second) / added : 1
  const share = (cents: number) => (to ? (100 * cents) / to : 0) + '%'
  return (
    <div className="pay-course">
      <span className="sub">{t('payResultBefore')}</span>
      <span className="sub">{t(kind === 'balance' ? 'payResultTotal' : 'payResultAfter')}</span>
      <span>{euros(from)}</span>
      <strong>
        <span className="sr">{euros(to)}</span>
        <span aria-hidden="true">{euros(Math.round(from + (to - from) * risen))}</span>
      </strong>
      {kind !== 'owed' && (
        <svg className="pay-bar" aria-hidden="true">
          <rect width="100%" height="12" rx="3" />
          {[
            { name: 'before', start: 0, cents: from, full: 1 },
            { name: 'added', start: from, cents: credited, full: first },
            { name: 'bonus', start: from + credited, cents: bonus, full: second },
          ].map(({ name, start, cents, full }) => (
            <g key={name} className={name}>
              <rect x={share(start)} width={share(cents)} height="12" rx="3" />
              <rect className="full" x={share(start)} width={share(cents * full)} height="12" rx="3" />
            </g>
          ))}
        </svg>
      )}
      <span className="pay-parts">
        <span>
          {t('payResultAdded')} <b>{euros(credited)}</b>
        </span>
        {bonus > 0 && (
          <span className="bonus">
            {t('creditBonus')} <b>{euros(bonus)}</b>
          </span>
        )}
      </span>
      {notes.map(
        (note) =>
          note && (
            <span key={note} className="sub pay-note">
              {note}
            </span>
          ),
      )}
      {children}
    </div>
  )
}
