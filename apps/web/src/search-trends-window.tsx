import { useRef } from 'react'
import { Button, Dialog, Loading, TimeChart, YearBars } from '@crawlfoundry/ui'
import { Market } from '@crawlfoundry/contracts/keywords'
import type { Trend } from '@crawlfoundry/contracts/evaluations'
import { usePage } from './context.ts'
import { useEvaluations } from './evaluations-api.ts'
import { LoadProblem } from './evidence.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { adopt, lookup } from './keyword-window-adopt.ts'
import { useNarrow } from './window-frame.tsx'
import { adviceOf, asOfText, heatOf, monthName, monthYear, trendAverage } from './search-trends-data.ts'

// A phrase that is no keyword yet: its searches since 2019, its usual year and the way into
// the keyword database, where its details continue.
export function TrendWindow({ row, close }: { row: Trend; close: () => void }) {
  const { t, locale, client, site, openSite } = usePage()
  const box = useRef<HTMLDivElement>(null)
  const narrow = useNarrow(box, 520)
  const api = useEvaluations()
  const query = useSiteQuery(['search-trend', row.id], (signal) => api.trend(row.id, signal))
  const command = useCommand('search-trend')
  const n = (value: number) => value.toLocaleString(locale)
  const when = adviceOf(row, t, locale)
  const { months, label } = heatOf(row, t, locale)
  const strong = new Set(row.strong)
  const change = row.yearChange === null ? null : Math.round(row.yearChange)
  const market = Market.parse({
    ...{ market: row.market, language: row.language },
    ...{ device: 'desktop', engine: 'google', location: null },
  })
  async function save() {
    await adopt(client, market, [row.phrase], { type: 'save' })
    const found = await lookup(client, market, [row.phrase], new AbortController().signal)
    return found.get(row.phrase)
  }
  const course = query.data?.months ?? []
  const tick = new Intl.DateTimeFormat(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' })
  return (
    <Dialog title={row.phrase} closeLabel={t('close')} close={close} dismissible>
      <div className="kd-buy tr-window">
        <div className="kd-buy-body" ref={box}>
          <dl className="tr-facts">
            <div>
              <dt>{t('trFactSearches')}</dt>
              <dd>{trendAverage(row, t, locale)}</dd>
            </div>
            <div>
              <dt>{t('trFactYear')}</dt>
              <dd className={change ? (change > 0 ? 'up' : 'down') : undefined}>
                {change === null
                  ? '–'
                  : change.toLocaleString(locale, { signDisplay: 'exceptZero' }) + ' %'}
              </dd>
            </div>
            <div>
              <dt>{t('trFactPeak')}</dt>
              <dd>{row.peaksIn ? monthName(row.peaksIn, locale) : '–'}</dd>
            </div>
            <div>
              <dt>{t('trFactWhen')}</dt>
              <dd className={when.tone}>{when.title}</dd>
            </div>
          </dl>
          <section className="tr-course">
            <h3>{course[0] ? t('trSince', { year: course[0].month.slice(0, 4) }) : t('trSearches')}</h3>
            <div className="tr-chart">
              {query.isError ? (
                <LoadProblem query={query} />
              ) : !query.data ? (
                <Loading label={t('loading')} />
              ) : course.length > 1 ? (
                <TimeChart
                  area
                  legend={false}
                  title={t('trSearches')}
                  source="search"
                  height={narrow ? 120 : 168}
                  series={{
                    label: t('trSearches'),
                    points: course.map(({ month, volume }) => ({ date: month + '-01', value: volume })),
                  }}
                  display={n}
                  tick={(day) => tick.format(Date.parse(day))}
                  date={(day) => monthYear(day.slice(0, 7), locale)}
                />
              ) : course[0] ? (
                <p>
                  {t('trSingle', {
                    month: monthYear(course[0].month, locale),
                    value: n(course[0].volume),
                  })}
                </p>
              ) : (
                <p className="sub">{t('trNoVolume')}</p>
              )}
            </div>
          </section>
          {row.index.length > 0 && (
            <section className="tr-course">
              <h3>{t('trUsual')}</h3>
              <YearBars
                label={label}
                months={months.map((month, i) => ({ ...month, marked: strong.has(i + 1) }))}
              />
            </section>
          )}
          {command.problemIn(close)}
        </div>
        <div className="actions end">
          <span className="sub tr-as-of">
            {asOfText(
              {
                ...{ measuredAt: row.at, places: [row] },
                through: course.at(-1)?.month ?? null,
              },
              t,
              locale,
            )}
          </span>
          {site.canStart && (
            <Button
              variant="primary"
              icon={command.pending ? 'loading' : 'bookmark'}
              disabled={command.pending}
              onClick={() =>
                command.run(save, (id) => {
                  close()
                  if (id) openSite(site, '/keyword', { term: id, origin: 'database' })
                })
              }
            >
              {t('trAdoptOne')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
