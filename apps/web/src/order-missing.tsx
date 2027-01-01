import './order-missing.css'
import type { ReactNode } from 'react'
import { Part } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

// What an order brought and what it lacks, the same picture for every kind of order: how much is
// there, what is missing, what was charged and what another attempt costs.

// How much of the order is there, as one bar with its numbers.
export function Balance({
  title,
  done,
  running = 0,
  total,
}: {
  // Such as "12 of 13 keywords are there".
  title: string
  done: number
  running?: number
  total: number
}) {
  const { t } = usePage()
  const missing = Math.max(0, total - done - running)
  return (
    <div className="om-balance">
      <p>
        <strong>{title}</strong>
        {running > 0 && <span data-tone="info">{t('omRunning', { count: running })}</span>}
        {missing > 0 && <span data-tone="warn">{t('omMissing', { count: missing })}</span>}
      </p>
      <div className="om-bar" aria-hidden="true">
        {done > 0 && <Part value={done} className="om-there" />}
        {running > 0 && <Part value={running} className="om-running" />}
        {missing > 0 && <Part value={missing} className="om-missing" />}
      </div>
    </div>
  )
}

// The names of what is missing, by website.
export type MissingEntry = { site: string; what: string; detail: string }
export function MissingList({ entries }: { entries: readonly MissingEntry[] }) {
  return (
    <div className="om-list">
      {[...Map.groupBy(entries, (entry) => entry.site)].map(([site, list]) => (
        <section key={site}>
          <h3>{site}</h3>
          <ul>
            {list.map(({ what, detail }, index) => (
              <li key={index}>
                <strong title={what}>{what}</strong>
                <span className="sub" title={detail}>
                  {detail}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

// What the order cost so far beside what the new attempt costs on top.
export function MissingCosts({
  before,
  next,
  extra = false,
  free = false,
}: {
  before: ReactNode
  // Undefined while the price is on its way.
  next: ReactNode | undefined
  extra?: boolean
  free?: boolean
}) {
  const { t } = usePage()
  return (
    <dl className="om-costs">
      <div>
        <dt>{t('omBefore')}</dt>
        <dd>{before}</dd>
      </div>
      <div aria-busy={next === undefined}>
        <dt>{t(free ? 'omNextFree' : 'omNext')}</dt>
        <dd>{next ?? <i className="om-bone" />}</dd>
        {extra && <dd className="sub">{t('omExtra')}</dd>}
      </div>
    </dl>
  )
}
