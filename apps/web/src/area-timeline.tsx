import { useLayoutEffect, useRef } from 'react'
import { Button } from '@crawlfoundry/ui'
import { documentPage } from '@crawlfoundry/contracts/documents'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { areaTime } from './area-data.ts'
import type { Locale } from './messages.ts'

export const dayLabel = (at: number, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(at)

// The dates of one series, newest first in the data and oldest first on screen.
export function AreaTimeline({
  dates,
  selected,
  choose,
  page,
  total,
  change,
}: {
  dates: { id: string; observedAt: number }[]
  selected: string
  choose: (id: string) => void
  page: number
  total: number
  change: (page: number) => void
}) {
  const { t, locale } = usePage()
  const track = useRef<HTMLDivElement>(null)
  const shown = dates.map((row) => row.id).join()
  useLayoutEffect(() => {
    function reveal() {
      const node = track.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      if (node?.parentElement)
        node.parentElement.scrollLeft =
          node.offsetLeft - node.parentElement.clientWidth / 2 + node.offsetWidth / 2
    }
    reveal()
    window.addEventListener('resize', reveal)
    return () => window.removeEventListener('resize', reveal)
  }, [shown, selected])
  const index = dates.findIndex((row) => row.id === selected)
  return (
    <div className="ar-dates">
      <div className="feature-row">
        {(['arOlder', 'arNewer'] as const).map((label, i) => {
          const target = index < 0 ? undefined : dates[index + (i === 0 ? 1 : -1)]
          return (
            <Button
              key={label}
              icon={i === 0 ? 'left' : 'right'}
              aria-label={t(label)}
              disabled={!target}
              onClick={() => {
                if (target) choose(target.id)
              }}
            />
          )
        })}
      </div>
      <div ref={track} className="ar-track">
        {dates.toReversed().map((row) => (
          <Button
            variant="ghost"
            key={row.id}
            title={areaTime(row.observedAt, locale)}
            aria-label={dayLabel(row.observedAt, locale) + ' · ' + areaTime(row.observedAt, locale)}
            aria-pressed={row.id === selected}
            onClick={() => choose(row.id)}
          >
            {dayLabel(row.observedAt, locale)}
          </Button>
        ))}
      </div>
      {total > documentPage && <Pages page={page} total={total} limit={documentPage} change={change} />}
    </div>
  )
}
