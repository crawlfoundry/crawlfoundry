import { useState } from 'react'
import { Button, Dialog, UrlLink } from '@crawlfoundry/ui'
import {
  speedChange,
  speedCourse,
  speedDays,
  speedOf,
  speedValue,
  type SpeedPage,
  type SpeedPages,
} from '@crawlfoundry/contracts/chrome-speed'
import { coreMetrics } from '@crawlfoundry/contracts/vitals'
import { formatDay } from './analytics-labels.ts'
import { speedAxis } from './chrome-speed-axis.ts'
import {
  pageDays,
  pagesQuery,
  perMetric,
  sinceOf,
  type SpeedCourse,
  type SpeedMetric,
  type SpeedRow,
} from './chrome-speed-data.ts'
import { useSpeedFetch } from './chrome-speed-fetch.tsx'
import { SpeedCards, type SpeedCard } from './chrome-speed-parts.tsx'
import { useSpeedTasks } from './chrome-speed-tasks.ts'
import { LineChart, Mark } from './competitors-chart.tsx'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

// One page: real visitors beside the lab, and its course beside the whole website. The window
// keeps its size whichever value is chosen.
export function SpeedPageDialog({
  page,
  audit,
  own,
  mayFetch,
  close,
}: {
  page: SpeedPage
  audit: SpeedPages['audit']
  own: SpeedRow | undefined
  mayFetch: boolean
  close: () => void
}) {
  const { client, t, locale, site, search, openSite } = usePage()
  const [metric, choose] = useState<SpeedMetric>(search.spMetric ?? 'lcp')
  const { fetch, pending, problem, say, toast } = useSpeedFetch()
  const tasks = useSpeedTasks(say)
  const { path, state, urlId } = page
  const { device } = pagesQuery(search)
  const query = useSiteQuery(['chrome-speed-page', path], (signal) =>
    client.chromeSpeed({ page: path }, signal),
  )
  const weeks = query.data?.hosts[0]?.readings.find((reading) => reading.device === device)?.weeks ?? []
  const days = speedDays([...weeks.map(({ to }) => to), ...pageDays(page)])
  const courses = perMetric((name): SpeedCourse => {
    const course = speedCourse(days, speedOf(weeks, name))
    return { value: speedValue(page, name), course, change: speedChange(course) }
  })
  const cards = perMetric((name): SpeedCard => ({
    ...courses[name],
    lab: name === 'inp' ? null : (page.lab?.[name] ?? null),
    since: sinceOf(days, courses[name].course),
  }))
  const slow = coreMetrics.some((name) => (courses[name].value?.rating ?? 'good') !== 'good')
  const whole = own && speedCourse(days, speedOf(own.reading?.weeks ?? [], metric))
  const lines = [
    {
      key: 'page',
      side: { host: t('csThisPage'), color: 'var(--viz-self)', shape: 'circle', own: true },
      values: courses[metric].course,
    },
    ...(whole
      ? [
          {
            key: 'site',
            side: { host: t('csWholeSite'), color: 'var(--viz-neutral)', shape: 'square', own: false },
            values: whole,
          },
        ]
      : []),
  ] as Parameters<typeof LineChart>[0]['lines']
  return (
    <Dialog title={path} close={close} closeLabel={t('close')}>
      <div className="stack rv-page">
        {problem}
        {tasks.problem}
        {state === 'measured' ? (
          <>
            <SpeedCards
              cards={cards}
              selected={metric}
              change={choose}
              labTitle={t(page.lab ? 'csLabPage' : 'csLabNone')}
            />
            <div className="rv-page-chart">
              <LineChart
                days={days}
                lines={lines}
                dayText={(day) => formatDay(day, locale, false)}
                height={230}
                width={720}
                label={t('csCourseOf', { metric: metric.toUpperCase() })}
                {...speedAxis(
                  metric,
                  lines.flatMap(({ values }) => values),
                  t,
                  locale,
                )}
              />
              <p className="rv-key">
                {lines.map(({ key, side }) => (
                  <span key={key}>
                    <Mark side={side} /> {side.host}
                  </span>
                ))}
              </p>
            </div>
          </>
        ) : (
          <p>{t(`csPage_${state}`)}</p>
        )}
        <div className="actions end">
          <span className="rv-page-link">
            <UrlLink url={(site.origin ?? 'https://' + site.domain) + path} />
          </span>
          {urlId && audit && (
            <Button
              icon="audit"
              onClick={() =>
                openSite(site, '/audit', { ansicht: 'urls', report: audit.auditId, url: urlId })
              }
            >
              {t('csFindings')}
            </Button>
          )}
          {mayFetch && (
            <Button
              icon={pending ? 'loading' : 'refresh'}
              disabled={pending}
              onClick={() => fetch({ pages: [path] })}
            >
              {t('csFetch')}
            </Button>
          )}
          {tasks.possible && slow && (
            <Button
              variant="primary"
              icon={tasks.pending ? 'loading' : 'list'}
              disabled={tasks.pending}
              onClick={() => tasks.open([path])}
            >
              {t('csTask')}
            </Button>
          )}
        </div>
        {toast}
      </div>
    </Dialog>
  )
}
